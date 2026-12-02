import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import * as z from 'zod'
import { Timer } from 'lucide-react-native'
import type { ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../transport/connection/connection-state'
import { useRouteShown } from '../../navigation/route-shown'
import { useOptionalHostProtocolGates } from '../../components/host-connection/host-protocol-gates-context'
import { ORCHESTRATION_WORKER_KEEP_OPEN_RUNTIME_CAPABILITY } from '../../../../src/shared/orchestration/orchestration-runtime-capabilities'
import {
  pollWorkerAutoClose,
  publishWorkerAutoClose,
  readPublishedWorkerAutoClose,
  readWorkerAutoClosePollReply,
  readWorkerAutoCloseReply,
  subscribeWorkerAutoClose,
  type WorkerAutoCloseState
} from '../../../../src/shared/orchestration/workers/worker-auto-close'
import type { MobileSessionTab } from './mobile-session-tabs'

export type MobileWorkerSubject = { terminal: string } | { sessionId: string }

export function workerSubjectOf(tab: MobileSessionTab | undefined): MobileWorkerSubject | null {
  if (tab?.type === 'agent-session') {
    return { sessionId: tab.sessionId }
  }
  return tab?.type === 'terminal' && typeof tab.terminal === 'string'
    ? { terminal: tab.terminal }
    : null
}

const autoCloseReplySchema = z.unknown().transform(readWorkerAutoCloseReply)
const autoClosePollReplySchema = z.unknown().transform(readWorkerAutoClosePollReply)

const workerAutoCloseRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'orchestration.worker-auto-close',
    method: 'orchestration.workerAutoClose',
    acceptance: 'object-result-or-null',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('worker-auto-close', autoClosePollReplySchema)
  })
)

const workerKeepOpenSet = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'orchestration.worker-keep-open',
    method: 'orchestration.workerKeepOpen',
    acceptance: 'object-result-or-null',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('worker-keep-open', autoCloseReplySchema)
  })
)

const REQUEST_OPTIONS = { timeoutMs: 5_000, budgetSpansConnect: true }

function requestMobileWorkerAutoClose(client: RpcClient, subject: MobileWorkerSubject) {
  return workerAutoCloseRead
    .request(client, subject, REQUEST_OPTIONS)
    .then((reply) => workerAutoCloseRead.interpret(reply) ?? null)
    .catch(() => null)
}

export function readMobileWorkerAutoClose(
  client: RpcClient,
  subject: MobileWorkerSubject
): Promise<WorkerAutoCloseState | null> {
  return requestMobileWorkerAutoClose(client, subject).then((state) =>
    state === 'released' ? null : state
  )
}

export function setMobileWorkerKeptOpen(
  client: RpcClient,
  subject: MobileWorkerSubject,
  keep: boolean
): Promise<WorkerAutoCloseState | null> {
  return workerKeepOpenSet
    .request(client, { ...subject, keep }, REQUEST_OPTIONS)
    .then((reply) => workerKeepOpenSet.interpret(reply) ?? null)
    .then((state) => {
      publishWorkerAutoClose(JSON.stringify(subject), state)
      return state
    })
}

// An older host lacks the methods, so it is never asked.
function useHostKeepsWorkersOpen(): boolean {
  return (
    useOptionalHostProtocolGates()?.hostCapabilities.includes(
      ORCHESTRATION_WORKER_KEEP_OPEN_RUNTIME_CAPABILITY
    ) === true
  )
}

/** The open tab's auto-close state from its host while connected, plus the clock its countdown ticks on. */
export function useMobileWorkerAutoClose(
  client: RpcClient | null,
  connState: ConnectionState,
  subject: MobileWorkerSubject | null,
  chatOwnsProvider: boolean
): { state: WorkerAutoCloseState | null; nowMs: number; keepOpen: () => void } {
  const supported = useHostKeepsWorkersOpen()
  const key = subject ? JSON.stringify(subject) : null
  const subscribe = useCallback(
    (listener: () => void) => subscribeWorkerAutoClose(key, listener),
    [key]
  )
  const state = useSyncExternalStore(subscribe, () => readPublishedWorkerAutoClose(key))
  const [nowMs, setNowMs] = useState(() => Date.now())
  // Under another screen the countdown stops; the minute poll keeps its cadence, as a restart reads at once.
  const shown = useRouteShown()

  useEffect(() => {
    if (!key || !client || connState !== 'connected' || !subject || !supported) {
      return
    }
    return pollWorkerAutoClose(
      () => requestMobileWorkerAutoClose(client, subject),
      (next) => publishWorkerAutoClose(key, next)
    )
  }, [client, connState, key, supported, chatOwnsProvider])

  const ticking = shown && state !== null && !state.kept && state.closesAt !== null
  useEffect(() => {
    if (!ticking) {
      return
    }
    setNowMs(Date.now())
    const interval = setInterval(() => setNowMs(Date.now()), 1_000)
    return () => clearInterval(interval)
  }, [ticking])

  const keepOpen = useCallback(() => {
    if (key && client && subject) {
      publishWorkerAutoClose(key, { kept: true })
      void setMobileWorkerKeptOpen(client, subject, true).catch(() =>
        readMobileWorkerAutoClose(client, subject).then((next) => publishWorkerAutoClose(key, next))
      )
    }
  }, [client, key])

  return { state, nowMs, keepOpen }
}

/** For a long-pressed worker tab the user kept open: the sheet's Allow Auto-Close, else nothing. */
export function useMobileAllowAutoCloseActions(
  client: RpcClient | null,
  subject: MobileWorkerSubject | null
): ActionSheetAction[] {
  const t = useMobileTranslation()
  const supported = useHostKeepsWorkersOpen()
  const [kept, setKept] = useState<MobileWorkerSubject | null>(null)
  const key = subject ? JSON.stringify(subject) : null
  useEffect(() => {
    setKept(null)
    if (!client || !subject || !supported) {
      return
    }
    let cancelled = false
    void readMobileWorkerAutoClose(client, subject).then((state) => {
      if (!cancelled && state?.kept) {
        setKept(subject)
      }
    })
    return () => {
      cancelled = true
    }
  }, [client, key, supported])
  if (!client || !kept) {
    return []
  }
  return [
    {
      id: 'allowAutoClose',
      label: t('session.sheets.allowAutoClose', 'Allow auto-close'),
      icon: Timer,
      onPress: () => void setMobileWorkerKeptOpen(client, kept, false).catch(() => {})
    }
  ]
}
