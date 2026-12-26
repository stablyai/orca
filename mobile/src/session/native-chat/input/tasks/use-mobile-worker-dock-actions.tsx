// The Workers sheet's owner actions, as the desktop dock has them: move a worker to another computer
// (orchestration.workerMove, the desktop's call and targets) and start a new worker as this chat on
// the host, any host or pool it picks (orchestration.chatWorkerStart).
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import * as z from 'zod'
import { ArrowRightLeft, Monitor } from 'lucide-react-native'
import {
  readWorkerStartPlaces,
  type WorkerMoveTarget,
  type WorkerStartPlaces
} from '../../../../../../src/shared/orchestration/fleet-dashboard/worker-move-targets'
import type { WorkerDockEntry } from '../../../../../../src/shared/orchestration/dock/worker-dock'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '../../../../../../src/shared/agent-session/identity/orca-session-address'
import {
  ActionSheetModal,
  type ActionSheetAction
} from '../../../../components/sheets/ActionSheetModal'
import { chatWorkerStartParams } from '../../../../../../src/shared/orchestration/fleet-dashboard/worker-start-choices'
import { MobileNewWorkerSheet, type MobileNewWorkerStart } from './MobileNewWorkerSheet'
import { recalledWorkerStart, recordWorkerStart } from './mobile-worker-start-memory'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import {
  bindDeferredRpcOperation,
  defineRpcOperation
} from '../../../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../../../transport/rpc/rpc-operation-result-reader'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'

/** Who owns the sheet's workers: the chat, on the host the phone reads it from. */
export type MobileWorkerDockOwner = {
  client: RpcClient
  sessionId: string
  onToast?: (message: string) => void
}

/** The dock acts through the chat's own session, when it has one. */
export function useMobileWorkerDockOwner(
  source: Pick<MobileWorkerDockOwner, 'client' | 'sessionId'> | null,
  onToast: MobileWorkerDockOwner['onToast']
): MobileWorkerDockOwner | null {
  return useMemo(
    () => (source ? { client: source.client, sessionId: source.sessionId, onToast } : null),
    [source, onToast]
  )
}

const placesRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'orchestration.worker-dock-places',
    method: 'orchestration.workerMoveTargets',
    acceptance: 'object-result-or-null',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('worker-dock-places', z.object({}).passthrough())
  })
)

const workerMoveWrite = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'orchestration.worker-dock-move',
    method: 'orchestration.workerMove',
    acceptance: 'object-result-or-null',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('worker-dock-moved', z.object({}).passthrough())
  })
)

const chatWorkerStartWrite = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'orchestration.chat-worker-start',
    method: 'orchestration.chatWorkerStart',
    acceptance: 'object-result-or-null',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('chat-worker-started', z.object({}).passthrough())
  })
)

const READ_OPTIONS = { timeoutMs: 5_000, budgetSpansConnect: true }
// A move seals, copies and resumes a turn; a pool start may wait for its pod: minutes, not seconds.
const WRITE_OPTIONS = { timeoutMs: 600_000, failWhenDisconnected: true }

type Remembered = { place: string; agent: string | null } | null

/** `sheetOpen`: where workers can go is read as the running sheet opens, however it was opened. */
export function useMobileWorkerDockActions(
  owner: MobileWorkerDockOwner | null | undefined,
  sheetOpen: boolean
): {
  canMove: boolean
  move: (row: WorkerDockEntry) => void
  newWorker: (() => void) | null
  sheets: ReactNode
} {
  const t = useMobileTranslation()
  const client = owner?.client ?? null
  const party =
    owner && isOrcaSessionId(owner.sessionId) ? formatOrcaSessionAddress(owner.sessionId) : null
  const toast = owner?.onToast
  // undefined until read; null when the computer could not say (an older one with its fleet off).
  const [places, setPlaces] = useState<WorkerStartPlaces | null | undefined>(undefined)
  const [moving, setMoving] = useState<WorkerDockEntry | null>(null)
  const [asking, setAsking] = useState(false)
  const [remembered, setRemembered] = useState<Remembered>(null)
  const refresh = useCallback(() => {
    if (!client) {
      return
    }
    void placesRead
      .request(client, { forStart: true }, READ_OPTIONS)
      .then((reply) => placesRead.interpret(reply))
      .then((answer) => setPlaces(readWorkerStartPlaces(answer)))
      .catch(() => setPlaces(null))
  }, [client])
  useEffect(() => {
    if (sheetOpen) {
      refresh()
    }
  }, [sheetOpen, refresh])
  const say = (message: string) => toast?.(message)
  const moveTo = async (row: WorkerDockEntry, to: WorkerMoveTarget): Promise<void> => {
    if (!client) {
      return
    }
    const name = to.name ?? t('components.native-chat.workerDock.moveHere', 'This computer')
    say(t('components.native-chat.workerDock.moveStarted', 'Moving to {{name}}…', { name }))
    const reply = await workerMoveWrite
      .request(client, { dispatch: row.dispatchId, to: to.id }, WRITE_OPTIONS)
      .catch((error: unknown) => ({ ok: false as const, error: { message: String(error) } }))
    if (!reply.ok) {
      say(
        `${t('components.native-chat.workerDock.moveFailed', "Couldn't move this worker")}: ${reply.error.message}`
      )
    }
  }
  const start = async (picked: MobileNewWorkerStart): Promise<void> => {
    if (!client || !party) {
      return
    }
    say(t('components.native-chat.workerDock.newWorkerStarting', 'Starting…'))
    const reply = await chatWorkerStartWrite
      .request(
        client,
        chatWorkerStartParams(party, picked.spec, picked, picked.agent),
        WRITE_OPTIONS
      )
      .catch((error: unknown) => ({ ok: false as const, error: { message: String(error) } }))
    if (!reply.ok) {
      say(reply.error.message)
      return
    }
    void recordWorkerStart(party, { place: picked.place, agent: picked.agent })
  }
  const moveActions = (row: WorkerDockEntry): ActionSheetAction[] =>
    (places && places.fleet !== 'off' ? places.targets : [])
      .toSorted((a, b) => Number(a.worker === false) - Number(b.worker === false))
      .map((target) => ({
        id: target.id,
        label: target.name ?? t('components.native-chat.workerDock.moveHere', 'This computer'),
        icon: target.name ? ArrowRightLeft : Monitor,
        disabled: target.worker === false,
        ...(target.worker === false
          ? {
              hint: t(
                'components.native-chat.workerDock.moveNotWorker',
                'Not a worker: make it one in Fleet.'
              )
            }
          : {}),
        closeBeforePress: true,
        onPress: () => {
          setMoving(null)
          void moveTo(row, target)
        }
      }))
  const sheets = (
    <>
      <ActionSheetModal
        visible={moving !== null}
        title={
          moving
            ? t('components.native-chat.workerDock.moveName', 'Move {{name}} to another computer', {
                name: moving.title || moving.name
              })
            : ''
        }
        actions={moving ? moveActions(moving) : []}
        onClose={() => setMoving(null)}
      />
      <MobileNewWorkerSheet
        visible={asking}
        places={places}
        remembered={remembered}
        onCancel={() => setAsking(false)}
        onStart={(picked) => {
          setAsking(false)
          void start(picked)
        }}
      />
    </>
  )
  return {
    canMove: Boolean(places && places.fleet !== 'off' && places.targets.length > 0),
    move: setMoving,
    newWorker:
      client && party
        ? () => {
            // The sheet opens on this chat's last choice once it is read; the default until then.
            void recalledWorkerStart(party).then(setRemembered)
            setAsking(true)
          }
        : null,
    sheets
  }
}
