import { useContext, useState } from 'react'
import { Text, View } from 'react-native'
import { Timer } from 'lucide-react-native'
import { approvalRecordTool } from '#shared/agent-session/requests/prompts/agent-session-approval-tool'
import { workerApprovalOfferedDecisions } from '#shared/orchestration/approvals/worker-approval-payload'
import { workerApprovalTimeLeft } from '#shared/orchestration/approvals/worker-approval-time-left'
import { useNow } from '../../../../hooks/use-now'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { spacing, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { MobileAgentMessageOpenContext } from '../../transcript/agent-messages/mobile-agent-message-context'
import { MobileNativeChatPermission } from './MobileNativeChatPermission'
import { MobileNativeChatPromptCardSlot } from './MobileNativeChatPromptCardSlot'
import type { MobileNativeChatCollapsedPrompt } from './MobileNativeChatPromptStrip'
import type { MobileWorkerApproval, MobileWorkerApprovals } from './use-mobile-worker-approvals'
import { pairedServerAskSlot } from './MobilePairedServerAsk'
import { useMobilePromptTypingDeferral } from './use-mobile-prompt-typing-deferral'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'

type WorkerApprovalSlot = {
  card: React.JSX.Element | null
  strip: MobileNativeChatCollapsedPrompt | null
}

/** A coordinator's oldest open worker prompt, on the chat's approval card, while the chat has no
 *  prompt of its own, with how many wait behind it and Claude's countdown; folding it gives the
 *  composer back and leaves its line in the prompt strip. */
export function useMobileNativeChatWorkerApprovalSlot(
  approvals: MobileWorkerApprovals | undefined,
  chatHasPrompt: boolean,
  notice?: string | null,
  deferWhileTyping = false
): WorkerApprovalSlot {
  const slot = useWorkerApprovalCard(approvals, chatHasPrompt, notice, deferWhileTyping)
  // In the chat's own prompt slot, so a tall request can't push the conversation off screen.
  return slot.card
    ? {
        ...slot,
        card: (
          <MobileNativeChatPromptCardSlot key={slot.card.key}>
            {slot.card}
          </MobileNativeChatPromptCardSlot>
        )
      }
    : slot
}

function useWorkerApprovalCard(
  approvals: MobileWorkerApprovals | undefined,
  chatHasPrompt: boolean,
  notice: string | null | undefined,
  deferWhileTyping: boolean
): WorkerApprovalSlot {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const [folded, setFolded] = useState<string | null>(null)
  // The chat's own sender opener, as an agent message's name opens its sender.
  const openSender = useContext(MobileAgentMessageOpenContext)
  const entry = chatHasPrompt ? undefined : approvals?.open[0]
  const pairedCard = chatHasPrompt || entry ? undefined : approvals?.pairedServerAsks?.open[0]
  const activeId = entry
    ? `worker:${entry.approval.approvalId}`
    : pairedCard
      ? `paired:${pairedCard.messageId}`
      : null
  const typingDeferral = useMobilePromptTypingDeferral(activeId, deferWhileTyping)
  const setFoldedOrExpand = (key: string | null): void => {
    setFolded(key)
    if (key === null) {
      typingDeferral.expand()
    }
  }
  if (approvals?.pairedServerAsks && pairedCard) {
    return pairedServerAskSlot(
      approvals.pairedServerAsks,
      pairedCard,
      typingDeferral.deferred ? pairedCard.messageId : folded,
      setFoldedOrExpand,
      t,
      notice
    )
  }
  if (!approvals || !entry) {
    return { card: null, strip: null }
  }
  const { approvalId, summary } = entry.approval
  const offeredActions = workerApprovalOfferedDecisions(entry.approval)
  const tool = approvalRecordTool(summary.tool, summary.title)
  // Without a named tool the title is the agent's own sentence ("Run a command?").
  const title = summary.tool
    ? t('chat.workerApproval.allowFor', 'Allow {{tool}} for {{worker}}?', {
        tool,
        worker: entry.worker.label
      })
    : t('chat.workerApproval.title', '{{worker}} · {{title}}', {
        worker: entry.worker.label,
        title: summary.title
      })
  if (folded === approvalId || typingDeferral.deferred) {
    return { card: null, strip: { title, expand: () => setFoldedOrExpand(null) } }
  }
  // Workers, not prompts: one worker's helpers can each ask at once.
  const waiting = new Set(approvals.open.map((open) => open.worker.partyKey)).size
  const { expiresAt } = entry.approval
  return {
    strip: null,
    card: (
      <MobileNativeChatPermission
        key={approvalId}
        preserveTitle
        permission={{
          title,
          toolName: tool,
          ...(summary.automaticReview ? { automaticReview: summary.automaticReview } : {}),
          ...(summary.reason ? { decisionReason: summary.reason } : {}),
          ...(summary.detail ? { detail: summary.detail } : {}),
          options: offeredActions.map((decision) =>
            decision === 'allow'
              ? {
                  label: t('chat.workerApproval.allow', 'Allow'),
                  send: decision,
                  intent: 'allow_once'
                }
              : decision === 'allowForSession'
                ? {
                    label: t('chat.approval.allowForSession', 'Allow for this session'),
                    send: decision,
                    intent: 'allow_always'
                  }
                : {
                    label: t('chat.workerApproval.deny', 'Deny'),
                    send: decision,
                    declines: true,
                    intent: 'reject_once'
                  }
          )
        }}
        note={
          waiting > 1 || expiresAt ? (
            <View style={styles.notes}>
              {waiting > 1 ? (
                <Text style={styles.noteText}>
                  {t('chat.workerApproval.waiting', '{{count}} workers waiting · oldest first', {
                    count: waiting
                  })}
                </Text>
              ) : null}
              {expiresAt ? <WorkerApprovalCountdown expiresAt={expiresAt} /> : null}
            </View>
          ) : undefined
        }
        onOpenWorker={workerOpener(openSender, entry) ?? undefined}
        notice={notice}
        onRespond={async (send) => {
          const decision = offeredActions.find((action) => action === send)
          return decision ? approvals.answer(entry, decision) : false
        }}
        onCollapse={() => setFolded(approvalId)}
      />
    )
  }
}

/** Opens the worker that asked, through the chat's own sender opener. */
export function workerOpener(
  openSender: React.ContextType<typeof MobileAgentMessageOpenContext>,
  entry: MobileWorkerApproval
): (() => void) | null {
  return dispatchOpener(openSender, entry.approval.worker.dispatchId, entry.worker.label)
}

/** Opens a worker by its Dispatch, as the desktop's Open worker finds it on its host. */
export function dispatchOpener(
  openSender: React.ContextType<typeof MobileAgentMessageOpenContext>,
  dispatchId: string,
  name: string
): (() => void) | null {
  const worker = {
    party: { address: `dispatch:${dispatchId}`, terminalHandle: null, orcaSessionId: null },
    name
  }
  return openSender
    ? () => openSender({ kind: 'agent', senders: [worker], orchestration: null }, worker)
    : null
}

/** Claude's own deadline, ticking each second here alone; gone once it passes. */
function WorkerApprovalCountdown({ expiresAt }: { expiresAt: string }) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const timeLeft = workerApprovalTimeLeft(expiresAt, useNow(1_000))
  return timeLeft ? (
    <View style={styles.countdown}>
      <Timer size={14} strokeWidth={2.2} color={colors.textSecondary} />
      <Text style={styles.noteText}>
        {t(
          'chat.workerApproval.countdown',
          'Claude denies it on its own in {{time}} if nobody answers.',
          { time: timeLeft }
        )}
      </Text>
    </View>
  ) : null
}

const stylesSheet = themedStyleSheet((colors) => ({
  notes: { gap: spacing.xs },
  countdown: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  noteText: {
    flexShrink: 1,
    fontSize: typography.metaSize,
    color: colors.textSecondary,
    fontVariant: ['tabular-nums']
  }
}))
