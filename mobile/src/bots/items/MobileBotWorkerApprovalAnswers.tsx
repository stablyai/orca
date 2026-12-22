// A worker's permission prompt on its Needs you row: bound summary/detail, then Allow and Deny.
// The list keeps one approvals stream per coordinator chat with a visible waiting worker (plus any
// coordinator with an active held worker approval so a same-timestamp follow-up shows immediately).
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import { Text } from 'react-native'
import { approvalRecordTool } from '#shared/agent-session/requests/prompts/agent-session-approval-tool'
import { workerApprovalOfferedDecisions } from '#shared/orchestration/approvals/worker-approval-payload'
import type { BotChatTreeWorker } from '#shared/bots/chat-tree/bot-chat-tree'
import { ReadFirst } from '../../components/bottom-drawer/ReadFirst'
import { LIST_ROW_PADDING } from '../../components/list/ListGroup'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import {
  useMobileWorkerApprovals,
  type MobileWorkerApproval
} from '../../session/native-chat/input/prompts/use-mobile-worker-approvals'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  NeedsYouApprovalContext,
  NeedsYouDecisionButtons,
  sent,
  somethingWrong,
  type Decision,
  type InlineApprovalConsent,
  type RowAnswers
} from './MobileBotNeedsYouChoices'
import {
  useHeldWorkerApprovalCoordinators,
  useHeldWorkerApprovalIds
} from './needs-you-held-answers'
import type { PhoneAsk } from './phone-needs-you-asks'
import {
  getWorkerApprovalStream,
  publishWorkerApprovalStream,
  subscribeWorkerApprovalStreams,
  unpublishWorkerApprovalStream,
  type CoordinatorApprovals,
  type WorkerApprovalScope
} from './worker-approval-stream-store'

type StreamProps = { client: RpcClient | null; disabled: boolean }

type WorkerApprovalPrompt = {
  approvals: CoordinatorApprovals
  entry: MobileWorkerApproval
  summaryLine: string
  consent: InlineApprovalConsent
}

export function VisibleWorkerApprovals({
  rows,
  shown,
  scope
}: {
  rows: readonly { key: string; ask?: PhoneAsk }[]
  shown: ReadonlySet<string>
  scope: WorkerApprovalScope
}) {
  useLayoutEffect(() => {
    const coordinators = new Set<string>()
    for (const { key, ask } of rows) {
      const target = ask?.open
      if (shown.has(key) && target && 'worker' in target && target.worker.dispatchId) {
        coordinators.add(target.coordinator)
      }
    }
    scope.setVisible(coordinators)
  }, [scope, rows, shown])
  useLayoutEffect(() => () => scope.setVisible(new Set()), [scope])
  return null
}

/** A second stream would publish an empty list on mount and hide the follow-up that mounted it. */
export function HeldWorkerApprovalStreams({
  scope,
  disabled
}: {
  scope: WorkerApprovalScope
  disabled: boolean
}) {
  const held = useHeldWorkerApprovalCoordinators()
  // Publish both sets during layout so Undo can transfer a stream without disconnecting it.
  useLayoutEffect(() => scope.setHeld(held), [scope, held])
  useLayoutEffect(() => () => scope.setHeld([]), [scope])
  const coordinators = useSyncExternalStore(scope.subscribe, scope.getSnapshot, scope.getSnapshot)
  return coordinators.map((id) => (
    <CoordinatorApprovalStream key={id} sessionId={id} client={scope.client} disabled={disabled} />
  ))
}

function CoordinatorApprovalStream({
  sessionId,
  client,
  disabled
}: StreamProps & { sessionId: string }) {
  const t = useMobileTranslation()
  const [publisher] = useState(() => Symbol())
  const answerError = useRef<string | null>(null)
  const onAnswerError = useCallback((message: string) => {
    answerError.current = message
  }, [])
  const connState = disabled ? 'disconnected' : 'connected'
  const { open, answer } = useMobileWorkerApprovals({ client, connState, sessionId, onAnswerError })
  const answerEntry = useCallback(
    async (
      entry: MobileWorkerApproval,
      decision: Parameters<CoordinatorApprovals['answer']>[1]
    ) => {
      answerError.current = null
      return (await answer(entry, decision)) ? null : (answerError.current ?? somethingWrong(t))
    },
    [answer, t]
  )
  useEffect(() => {
    publishWorkerApprovalStream(sessionId, publisher, { open, answer: answerEntry })
  }, [sessionId, publisher, open, answerEntry])
  useEffect(() => () => unpublishWorkerApprovalStream(sessionId, publisher), [sessionId, publisher])
  return null
}

/** Live unanswered worker approval prompt bound to the coordinator stream, with its display summary. */
export function useWorkerApprovalPrompt(
  coordinatorSessionId: string,
  dispatchId: string,
  askKey: string
): WorkerApprovalPrompt | null {
  const t = useMobileTranslation()
  const read = useCallback(
    () => getWorkerApprovalStream(coordinatorSessionId),
    [coordinatorSessionId]
  )
  const approvals = useSyncExternalStore(subscribeWorkerApprovalStreams, read, read)
  const heldIds = useHeldWorkerApprovalIds(askKey)
  const entry = approvals?.open.find(
    ({ approval }) => approval.worker.dispatchId === dispatchId && !heldIds.has(approval.approvalId)
  )
  if (!approvals || !entry) {
    return null
  }
  const { summary } = entry.approval
  const tool = approvalRecordTool(summary.tool, summary.title)
  const summaryLine = summary.tool
    ? t('chat.workerApproval.allowFor', 'Allow {{tool}} for {{worker}}?', {
        tool,
        worker: entry.worker.label
      })
    : t('chat.workerApproval.title', '{{worker}} · {{title}}', {
        worker: entry.worker.label,
        title: summary.title
      })
  const consent: InlineApprovalConsent = {
    toolName: tool,
    ...(summary.automaticReview ? { automaticReview: summary.automaticReview } : {}),
    ...(summary.reason ? { decisionReason: summary.reason } : {}),
    ...(summary.detail ? { detail: summary.detail } : {})
  }
  return { approvals, entry, summaryLine, consent }
}

export function WorkerApprovalAnswers({
  worker,
  coordinatorSessionId,
  askKey,
  prompt: providedPrompt,
  summaryShownInRow = false,
  title,
  disabled,
  answer
}: RowAnswers & {
  worker: BotChatTreeWorker
  coordinatorSessionId: string
  askKey?: string
  prompt?: WorkerApprovalPrompt | null
  /** True when the enclosing row already renders `prompt.summaryLine` as its subtitle. */
  summaryShownInRow?: boolean
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const livePrompt = useWorkerApprovalPrompt(
    coordinatorSessionId,
    worker.dispatchId ?? '',
    askKey ?? `worker:${worker.key}@`
  )
  const prompt = providedPrompt !== undefined ? providedPrompt : livePrompt
  if (!prompt) {
    return null
  }
  const { approvals, entry, summaryLine, consent } = prompt
  const choices = workerApprovalOfferedDecisions(entry.approval).map((decision): Decision => {
    const label =
      decision === 'allow'
        ? t('chat.workerApproval.allow', 'Allow')
        : decision === 'allowForSession'
          ? t('chat.approval.allowForSession', 'Allow for this session')
          : t('chat.workerApproval.deny', 'Deny')
    return {
      key: `${entry.approval.approvalId}:${decision}`,
      label,
      role: decision === 'allow' ? 'primary' : decision === 'deny' ? 'decline' : 'more',
      onPress: () =>
        answer(sent(t, label), () => approvals.answer(entry, decision), {
          workerApproval: {
            approvalId: entry.approval.approvalId,
            coordinatorSessionId,
            dispatchId: entry.approval.worker.dispatchId
          }
        })
    }
  })
  return (
    // Keyed, or a menu left open, or a tap on its way, would act on the worker's next prompt.
    <ReadFirst key={entry.approval.approvalId}>
      {!summaryShownInRow ? (
        <Text testID="needs-you-worker-approval-summary" style={styles.summary}>
          {summaryLine}
        </Text>
      ) : null}
      <NeedsYouApprovalContext consent={consent} />
      <NeedsYouDecisionButtons choices={choices} title={title} disabled={disabled} />
    </ReadFirst>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  summary: {
    ...type.rowSubtitle,
    color: colors.textSecondary,
    paddingHorizontal: LIST_ROW_PADDING,
    paddingBottom: spacing.sm
  }
}))
