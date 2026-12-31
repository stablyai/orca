import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import * as z from 'zod'
import { Timer } from 'lucide-react-native'
import type { ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { isRpcDeliveryUnknown } from '../../transport/rpc/rpc-delivery-ambiguity'
import type { ConnectionState } from '../../transport/connection/connection-state'
import { useRouteShown } from '../../navigation/route-shown'
import { useOptionalHostProtocolGates } from '../../components/host-connection/host-protocol-gates-context'
import { ORCHESTRATION_WORKER_KEEP_OPEN_RUNTIME_CAPABILITY } from '#shared/orchestration/orchestration-runtime-capabilities'
import {
  pollWorkerAutoClose,
  publishWorkerAutoClose,
  readPublishedIsWorker,
  readPublishedWorkerAutoClose,
  readWorkerAutoCloseReply,
  requestWorkerKeptOpen,
  subscribeWorkerAutoClose,
  workerAutoClosePollIntervalMs,
  type WorkerAutoCloseState
} from '#shared/orchestration/workers/worker-auto-close'
import type { MobileSessionTab } from './mobile-session-tabs'
import { failToast } from '../../components/feedback/fail-toast'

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

const workerReplySchema = z
  .looseObject({ worker: z.boolean().optional() })
  .transform((reply) => ({ state: readWorkerAutoCloseReply(reply), worker: reply.worker }))

const workerAutoCloseRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'orchestration.worker-auto-close',
    method: 'orchestration.workerAutoClose',
    acceptance: 'require-result-or-throw',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('worker-auto-close', workerReplySchema)
  })
)

const workerKeepOpenSet = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'orchestration.worker-keep-open',
    method: 'orchestration.workerKeepOpen',
    acceptance: 'require-result-or-throw',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('worker-keep-open', autoCloseReplySchema)
  })
)

const REQUEST_OPTIONS = { timeoutMs: 5_000, budgetSpansConnect: true }

export function readMobileWorkerAutoClose(
  client: RpcClient,
  subject: MobileWorkerSubject
): Promise<{ state: WorkerAutoCloseState | null; worker?: boolean }> {
  return askMobileWorkerAutoClose(client, subject).catch(() => ({ state: null }))
}

function askMobileWorkerAutoClose(client: RpcClient, subject: MobileWorkerSubject) {
  return workerAutoCloseRead
    .request(client, subject, REQUEST_OPTIONS)
    .then((reply) => workerAutoCloseRead.interpret(reply))
}

export function setMobileWorkerKeptOpen(
  client: RpcClient,
  subject: MobileWorkerSubject,
  keep: boolean
): Promise<WorkerAutoCloseState | null> {
  return workerKeepOpenSet
    .request(client, { ...subject, keep }, REQUEST_OPTIONS)
    .then((reply) => workerKeepOpenSet.interpret(reply))
    .then((state) => {
      publishWorkerAutoClose(JSON.stringify(subject), state)
      return state
    })
}

type ShowToast = (message: string, durationMs?: number) => void
type Translate = ReturnType<typeof useMobileTranslation>

function showAutoCloseUnchanged(showToast: ShowToast, t: Translate): void {
  failToast(
    showToast,
    t('session.workerAutoClose.changeFailed', "Couldn't change auto-close. Try again."),
    2400
  )
}

function keepMobileWorkerOpen(
  client: RpcClient,
  subject: MobileWorkerSubject,
  showToast: ShowToast,
  t: Translate
): void {
  const key = JSON.stringify(subject)
  void requestWorkerKeptOpen(key, readPublishedIsWorker(key) ? { kept: true } : null, {
    keep: () => setMobileWorkerKeptOpen(client, subject, true),
    read: () => askMobileWorkerAutoClose(client, subject).then(({ state }) => state),
    isKnownFailed: (error) => !isRpcDeliveryUnknown(error),
    onFailed: () => showAutoCloseUnchanged(showToast, t),
    onUnconfirmed: () =>
      failToast(
        showToast,
        t(
          'session.workerAutoClose.keepOpenUnconfirmed',
          'Orca couldn’t confirm that the worker will stay open.'
        ),
        2400
      )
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
  showToast: (message: string, durationMs?: number) => void
): { state: WorkerAutoCloseState | null; nowMs: number; keepOpen: () => void } {
  const t = useMobileTranslation()
  const supported = useHostKeepsWorkersOpen()
  const key = subject ? JSON.stringify(subject) : null
  const subscribe = useCallback(
    (listener: () => void) => subscribeWorkerAutoClose(key, listener),
    [key]
  )
  const state = useSyncExternalStore(subscribe, () => readPublishedWorkerAutoClose(key))
  const [nowMs, setNowMs] = useState(() => Date.now())
  // Under another screen both countdown and poll pause; returning keeps the last poll's cadence.
  const shown = useRouteShown()
  const nextPollRef = useRef<{
    client: RpcClient
    key: string
    at: number
    intervalMs: number
  } | null>(null)

  useEffect(() => {
    if (!key || !client || connState !== 'connected' || !subject || !supported) {
      nextPollRef.current = null
      return
    }
    const scheduled = nextPollRef.current
    if (scheduled && (scheduled.client !== client || scheduled.key !== key)) {
      nextPollRef.current = null
    }
    if (!shown) {
      return
    }
    const current = nextPollRef.current
    const initialDelayMs = current
      ? Math.min(current.intervalMs, Math.max(0, current.at - Date.now()))
      : 0
    let worker: boolean | undefined
    return pollWorkerAutoClose(
      () =>
        readMobileWorkerAutoClose(client, subject).then((reply) => {
          worker = reply.worker
          return reply.state
        }),
      (next) => {
        const intervalMs = workerAutoClosePollIntervalMs(next)
        nextPollRef.current = {
          client,
          key,
          at: Date.now() + intervalMs,
          intervalMs
        }
        publishWorkerAutoClose(key, next, worker)
      },
      initialDelayMs
    )
  }, [client, connState, key, shown, supported])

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
      keepMobileWorkerOpen(client, subject, showToast, t)
    }
  }, [client, key, showToast, t])

  return { state, nowMs, keepOpen }
}

/** The countdown banner carries the Worker badge; a terminal bound to a worker is not one. */
export function showsWorkerBadge(state: WorkerAutoCloseState | null): boolean {
  return state !== null && !state.kept && state.closesAt !== null && !state.boundTo
}

/** Where a worker tab's one visible Worker label is; null when the tab is no worker. */
export function useMobileWorkerLabelPlace(
  tab: MobileSessionTab | undefined
): 'banner' | 'header' | null {
  const subject = workerSubjectOf(tab)
  const key = subject ? JSON.stringify(subject) : null
  const subscribe = useCallback(
    (listener: () => void) => subscribeWorkerAutoClose(key, listener),
    [key]
  )
  // A primitive snapshot, so the strip's polls and countdown don't re-render the header.
  return useSyncExternalStore(subscribe, () => {
    if (!readPublishedIsWorker(key)) {
      return null
    }
    return showsWorkerBadge(readPublishedWorkerAutoClose(key)) ? 'banner' : 'header'
  })
}

/** For a long-pressed worker tab: Keep open while it may still close, Allow auto-close once kept. */
export function useMobileWorkerKeepOpenActions(
  client: RpcClient | null,
  subject: MobileWorkerSubject | null,
  showToast: (message: string, durationMs?: number) => void
): ActionSheetAction[] {
  const t = useMobileTranslation()
  const supported = useHostKeepsWorkersOpen()
  const [read, setRead] = useState<{ subject: MobileWorkerSubject; kept: boolean } | null>(null)
  const key = subject ? JSON.stringify(subject) : null
  useEffect(() => {
    setRead(null)
    if (!client || !subject || !supported) {
      return
    }
    let cancelled = false
    void readMobileWorkerAutoClose(client, subject).then(({ state }) => {
      if (!cancelled && state) {
        setRead({ subject, kept: state.kept })
      }
    })
    return () => {
      cancelled = true
    }
  }, [client, key, supported])
  if (!client || !read) {
    return []
  }
  const allowAutoClose = () =>
    void setMobileWorkerKeptOpen(client, read.subject, false).catch((error: unknown) => {
      // After a lost reply the host may have changed it.
      if (!isRpcDeliveryUnknown(error)) {
        showAutoCloseUnchanged(showToast, t)
      }
    })
  // The strip offers Keep open only once the countdown runs; this reaches a worker that still works.
  return [
    read.kept
      ? {
          id: 'allowAutoClose',
          label: t('session.sheets.allowAutoClose', 'Allow auto-close'),
          icon: Timer,
          onPress: allowAutoClose
        }
      : {
          id: 'keepOpen',
          label: t('session.workerAutoClose.keepOpen', 'Keep open'),
          icon: Timer,
          onPress: () => keepMobileWorkerOpen(client, read.subject, showToast, t)
        }
  ]
}
