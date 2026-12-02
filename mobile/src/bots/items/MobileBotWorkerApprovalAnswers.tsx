// A worker's permission prompt on its Needs you row: Allow, then Deny. The list keeps one approvals
// stream per coordinator chat with a waiting worker on it, as a recorded worker's dot may not say it
// waits; each of that chat's worker rows reads its own prompt from it, and only they wake on a change.
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'
import type { BotChatTreeWorker } from '../../../../src/shared/bots/bot-chat-tree'
import type { WorkerApprovalDecision } from '../../../../src/shared/orchestration/approvals/worker-approval-payload'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import {
  useMobileWorkerApprovals,
  type MobileWorkerApproval
} from '../../session/native-chat/input/prompts/use-mobile-worker-approvals'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { NeedsYouChips, sent, somethingWrong, type RowAnswers } from './MobileBotNeedsYouChips'
import type { PhoneAsk } from './phone-needs-you-asks'

type CoordinatorApprovals = {
  open: readonly MobileWorkerApproval[]
  /** What went wrong; null once the host took it. */
  answer: (entry: MobileWorkerApproval, decision: WorkerApprovalDecision) => Promise<string | null>
}

const streams = new Map<string, CoordinatorApprovals>()
const listeners = new Set<() => void>()

// Each row's snapshot is its coordinator's entry, so another coordinator's change renders none of them.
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

type StreamProps = { client: RpcClient | null; disabled: boolean }

/** One stream per coordinator chat with a waiting worker among the rows shown (not the folded ones). */
export function WorkerApprovalStreams({
  rows,
  shown,
  ...props
}: StreamProps & { rows: readonly { key: string; ask?: PhoneAsk }[]; shown: ReadonlySet<string> }) {
  const coordinators = new Set(
    rows.flatMap(({ key, ask }) =>
      shown.has(key) && ask?.open && 'worker' in ask.open && ask.open.worker.dispatchId
        ? [ask.open.coordinator]
        : []
    )
  )
  return [...coordinators].map((id) => (
    <CoordinatorApprovalStream key={id} sessionId={id} {...props} />
  ))
}

function CoordinatorApprovalStream({
  sessionId,
  client,
  disabled
}: StreamProps & { sessionId: string }) {
  const t = useMobileTranslation()
  const answerError = useRef<string | null>(null)
  const onAnswerError = useCallback((message: string) => {
    answerError.current = message
  }, [])
  const connState = disabled ? 'disconnected' : 'connected'
  const { open, answer } = useMobileWorkerApprovals({ client, connState, sessionId, onAnswerError })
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
}: RowAnswers & { worker: BotChatTreeWorker; coordinatorSessionId: string }) {
  const t = useMobileTranslation()
  const read = useCallback(() => streams.get(coordinatorSessionId), [coordinatorSessionId])
  const approvals = useSyncExternalStore(subscribe, read, read)
  const entry = approvals?.open.find(
    ({ approval }) => approval.worker.dispatchId === worker.dispatchId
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
  return <NeedsYouChips choices={choices} title={title} disabled={disabled} />
}
