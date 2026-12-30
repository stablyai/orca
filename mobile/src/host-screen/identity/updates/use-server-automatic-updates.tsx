import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import * as z from 'zod'
import { REMOTE_SERVER_UPDATE_MOBILE_CAPABILITY } from '../../../../../src/shared/remote-runtime/host-catalog/remote-server-update'
import type { RemoteServerUpdateSupport } from '../../../../../src/shared/remote-runtime/host-catalog/remote-server-update'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { subscribeSharedClientEvents } from '../../../transport/connection/shared-client-events'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../../transport/rpc/rpc-operation-result-reader'
import { SwitchRow } from '../../workspace-options/workspace-option-rows'
import { failToast } from '../../../components/feedback/fail-toast'

const SettingsSchema = z.looseObject({
  settings: z.looseObject({ serverAutomaticUpdates: z.boolean().optional().catch(undefined) })
})

const settingsRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'settings.get-server-automatic-updates',
    method: 'settings.get',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('server-automatic-updates', SettingsSchema)
  })
)

const settingsWrite = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'settings.update-server-automatic-updates',
    method: 'settings.update',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('server-automatic-updates-written', SettingsSchema)
  })
)

/** The switch's row and the line under its group, on a server that can update itself; both null for
 *  any other computer, and until it answers. */
export function useServerAutomaticUpdates(props: {
  client: RpcClient | null
  online: boolean
  hostCapabilities: readonly string[]
  support: RemoteServerUpdateSupport | undefined
  /** Lines the row up with rows that lead with an icon. */
  indent: boolean
  showToast: (message: string) => void
}): { row: ReactNode; note: string | null } {
  const t = useMobileTranslation()
  const { client, online, support, showToast } = props
  const updatesItself =
    props.hostCapabilities.includes(REMOTE_SERVER_UPDATE_MOBILE_CAPABILITY) &&
    support?.automatic === true &&
    support.installMode === 'supervised-headless-serve'
  const [saved, setSaved] = useState<boolean | undefined>(undefined)
  const [pending, setPending] = useState<boolean | null>(null)
  // Reads overlap (opening, a change elsewhere, a failed save); the newest one asked for decides.
  const reads = useRef({ asked: 0, shown: 0 })
  const read = useCallback(async (from: RpcClient): Promise<void> => {
    const order = ++reads.current.asked
    try {
      const { settings } = settingsRead.interpret(await settingsRead.request(from))
      if (order > reads.current.shown) {
        reads.current.shown = order
        setSaved(settings.serverAutomaticUpdates)
      }
    } catch {
      // A server that doesn't answer shows no switch, or keeps the last value it gave.
    }
  }, [])
  useEffect(() => {
    if (!client || !online || !updatesItself) {
      return
    }
    void read(client)
    return subscribeSharedClientEvents(client, (event) => {
      // A stream that reopened may have missed a change; one joined while live has not.
      const reopened = event.type === 'ready' && !('joined' in event)
      const changed =
        event.type === 'settingsChanged' &&
        (!Array.isArray(event.keys) || event.keys.includes('serverAutomaticUpdates'))
      if (reopened || changed) {
        void read(client)
      }
    })
  }, [client, online, updatesItself, read])
  const set = useCallback(
    async (on: boolean) => {
      if (!client) {
        return
      }
      setPending(on)
      try {
        settingsWrite.interpret(await settingsWrite.request(client, { serverAutomaticUpdates: on }))
        reads.current.shown = ++reads.current.asked
        setSaved(on)
        // Another device may have changed it while this was on its way.
        void read(client)
      } catch {
        failToast(showToast, t('host.updates.automaticNotSaved', 'Couldn’t save the setting'))
        // A lost reply may have saved it all the same.
        await read(client)
      }
      setPending(null)
    },
    [client, read, showToast, t]
  )
  if (!updatesItself || saved === undefined) {
    return { row: null, note: null }
  }
  const on = pending ?? saved
  return {
    row: (
      <SwitchRow
        key="automatic"
        indent={props.indent}
        label={t('host.updates.automatic', 'Update automatically')}
        value={on}
        disabled={!online || pending !== null}
        onChange={(next) => void set(next)}
      />
    ),
    note: on
      ? t('host.updates.automaticOnNote', 'Restarts only when nothing is running on it.')
      : t('host.updates.automaticOffNote', 'New versions show here for you to install.')
  }
}
