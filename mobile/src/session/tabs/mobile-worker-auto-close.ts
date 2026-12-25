import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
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
  readPublishedIsWorker,
  readPublishedWorkerAutoClose,
  readWorkerAutoCloseReply,
  subscribeWorkerAutoClose,
  workerAutoClosePollIntervalMs,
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
    acceptance: 'object-result-or-null',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('worker-keep-open', autoCloseReplySchema)
  })
)

const REQUEST_OPTIONS = { timeoutMs: 5_000, budgetSpansConnect: true }

function requestMobileWorkerAutoClose(
  client: RpcClient,
  subject: MobileWorkerSubject
): Promise<z.infer<typeof workerReplySchema>> {
  return workerAutoCloseRead
    .request(client, subject, REQUEST_OPTIONS)
    .then((reply) => workerAutoCloseRead.interpret(reply))
}

export function readMobileWorkerAutoClose(
  client: RpcClient,
  subject: MobileWorkerSubject
): Promise<WorkerAutoCloseState | null> {
  return requestMobileWorkerAutoClose(client, subject)
    .then((reply) => reply.state)
    .catch(() => null)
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
  subject: MobileWorkerSubject | null
): { state: WorkerAutoCloseState | null; nowMs: number; keepOpen: () => void } {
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
      // A failed read says nothing about the worker, so the poll keeps what was last known.
      () =>
        requestMobileWorkerAutoClose(client, subject)
          .then((reply) => {
            worker = reply.worker
            return reply.state
          })
          .catch(() => readPublishedWorkerAutoClose(key)),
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
      const current = readPublishedWorkerAutoClose(key)
      // A bound terminal leaves its worker instead of being kept as one.
      publishWorkerAutoClose(
        key,
        current && !current.kept && current.boundTo ? null : { kept: true }
      )
      void setMobileWorkerKeptOpen(client, subject, true).catch(() =>
        readMobileWorkerAutoClose(client, subject).then((next) => publishWorkerAutoClose(key, next))
      )
    }
  }, [client, key])

  return { state, nowMs, keepOpen }
}

/** Whether the tab is itself a worker, from the reply the strip polls. */
export function useMobileTabIsWorker(tab: MobileSessionTab | undefined): boolean {
  const subject = workerSubjectOf(tab)
  const key = subject ? JSON.stringify(subject) : null
  const subscribe = useCallback(
    (listener: () => void) => subscribeWorkerAutoClose(key, listener),
    [key]
  )
  // A boolean snapshot, so the strip's polls and countdown don't re-render the header.
  return useSyncExternalStore(subscribe, () => readPublishedIsWorker(key))
}

/** For a long-pressed worker tab: Keep open while it may still close, Allow auto-close once kept. */
export function useMobileWorkerKeepOpenActions(
  client: RpcClient | null,
  subject: MobileWorkerSubject | null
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
    void readMobileWorkerAutoClose(client, subject).then((state) => {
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
  // The strip offers Keep open only once the countdown runs; this reaches a worker that still works.
  return [
    read.kept
      ? {
          id: 'allowAutoClose',
          label: t('session.sheets.allowAutoClose', 'Allow auto-close'),
          icon: Timer,
          onPress: () => void setMobileWorkerKeptOpen(client, read.subject, false).catch(() => {})
        }
      : {
          id: 'keepOpen',
          label: t('session.workerAutoClose.keepOpen', 'Keep open'),
          icon: Timer,
          onPress: () => void setMobileWorkerKeptOpen(client, read.subject, true).catch(() => {})
        }
  ]
}
