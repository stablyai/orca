// A worker's permission prompt on its Needs you row: Allow, then Deny. The list keeps one approvals
// stream per coordinator chat with a worker waiting on it, and each of that chat's worker rows reads
// its own prompt from it.
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'
import type { BotChatTreeWorker } from '../../../../src/shared/bots/bot-chat-tree'
import type { WorkerApprovalDecision } from '../../../../src/shared/orchestration/approvals/worker-approval-payload'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import {
  useMobileWorkerApprovals,
  type MobileWorkerApproval,
  type MobileWorkerApprovals
} from '../../session/native-chat/input/prompts/use-mobile-worker-approvals'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { NeedsYouChips, sent, somethingWrong, type NeedsYouAnswer } from './MobileBotNeedsYouChips'
import type { PhoneAsk } from './phone-needs-you-asks'

type CoordinatorApprovals = {
  open: MobileWorkerApprovals['open']
  /** What went wrong; null once the host took it. */
  answer: (entry: MobileWorkerApproval, decision: WorkerApprovalDecision) => Promise<string | null>
}

const streams = new Map<string, CoordinatorApprovals>()
// By coordinator: one coordinator's prompts wake only its own rows.
const listeners = new Map<string, Set<() => void>>()

function publish(sessionId: string, approvals: CoordinatorApprovals | null): void {
  if (approvals) {
    streams.set(sessionId, approvals)
  } else {
    streams.delete(sessionId)
  }
  listeners.get(sessionId)?.forEach((listener) => listener())
}

function subscribeTo(sessionId: string, listener: () => void): () => void {
  const set = listeners.get(sessionId) ?? new Set()
  set.add(listener)
  listeners.set(sessionId, set)
  return () => {
    set.delete(listener)
    if (set.size === 0) {
      listeners.delete(sessionId)
    }
  }
}

/** The list's streams: one per coordinator chat with a waiting worker on it, as a recorded worker's
 *  dot may not say it waits on an approval. */
export function WorkerApprovalStreams({
  asks,
  client,
  disabled
}: {
  asks: readonly (PhoneAsk | undefined)[]
  client: RpcClient | null
  disabled: boolean
}) {
  const coordinators = new Set(
    asks.flatMap((ask) =>
      ask?.open && 'worker' in ask.open && ask.open.worker.dispatchId ? [ask.open.coordinator] : []
    )
  )
  return [...coordinators].map((id) => (
    <CoordinatorApprovalStream key={id} sessionId={id} client={client} disabled={disabled} />
  ))
}

function CoordinatorApprovalStream({
  sessionId,
  client,
  disabled
}: {
  sessionId: string
  client: RpcClient | null
  disabled: boolean
}) {
  const t = useMobileTranslation()
  const answerError = useRef<string | null>(null)
  const { open, answer } = useMobileWorkerApprovals({
    client,
    connState: disabled ? 'disconnected' : 'connected',
    sessionId,
    onAnswerError: (message) => {
      answerError.current = message
    }
  })
  // The answer call changes with each render; the rows see a new value only when the prompts do.
  const latest = useRef({ answer, t })
  latest.current = { answer, t }
  useEffect(() => {
    publish(sessionId, {
      open,
      answer: async (entry, decision) => {
        answerError.current = null
        const { answer: send, t: translate } = latest.current
        return (await send(entry, decision))
          ? null
          : (answerError.current ?? somethingWrong(translate))
      }
    })
  }, [sessionId, open])
  useEffect(() => () => publish(sessionId, null), [sessionId])
  return null
}

export function WorkerApprovalAnswers({
  worker,
  coordinatorSessionId,
  title,
  disabled,
  answer
}: {
  worker: BotChatTreeWorker
  coordinatorSessionId: string
  title: string
  disabled: boolean
  answer: NeedsYouAnswer
}) {
  const t = useMobileTranslation()
  const subscribe = useCallback(
    (listener: () => void) => subscribeTo(coordinatorSessionId, listener),
    [coordinatorSessionId]
  )
  const read = useCallback(() => streams.get(coordinatorSessionId), [coordinatorSessionId])
  const approvals = useSyncExternalStore(subscribe, read, read)
  const entry = approvals?.open.find(
    (open) => open.approval.worker.dispatchId === worker.dispatchId
  )
  if (!approvals || !entry) {
    return null
  }
  const choices = entry.approval.allowedActions.map((decision) => {
    const label =
      decision === 'allow'
        ? t('chat.workerApproval.allow', 'Allow')
        : t('chat.workerApproval.deny', 'Deny')
    return {
      label,
      quiet: decision !== 'allow',
      onPress: () => answer(sent(t, label), () => approvals.answer(entry, decision))
    }
  })
  return (
    <NeedsYouChips
      choices={[...choices.filter((c) => !c.quiet), ...choices.filter((c) => c.quiet)]}
      title={title}
      disabled={disabled}
    />
  )
}
