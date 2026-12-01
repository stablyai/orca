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
const listeners = new Set<() => void>()

function publish(sessionId: string, approvals: CoordinatorApprovals | null): void {
  if (approvals) {
    streams.set(sessionId, approvals)
  } else {
    streams.delete(sessionId)
  }
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The list's streams: one per coordinator chat that a waiting worker on it belongs to. */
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
      ask?.approval && ask.open && 'worker' in ask.open ? [ask.open.coordinator] : []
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
  useEffect(() => {
    publish(sessionId, {
      open,
      answer: async (entry, decision) => {
        answerError.current = null
        return (await answer(entry, decision)) ? null : (answerError.current ?? somethingWrong(t))
      }
    })
  }, [sessionId, open, answer, t])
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
