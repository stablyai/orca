// A coordinator chat's closed worker prompts, each one status line after the message before it was
// asked, in the desktop's words (NativeChatWorkerApprovalReceipt): shield, sentence, time; the
// command, any coordinator reason and Open worker open under it.
import { createContext, memo, useContext, useMemo } from 'react'
import { Pressable, Text, View } from 'react-native'
import { ShieldCheck, ShieldMinus, ShieldQuestion, ShieldX } from 'lucide-react-native'
import { anchorNativeChatTimedRows } from '../../../../../../src/shared/native-chat/transcript/native-chat-timed-row-anchors'
import {
  workerApprovalRecord,
  type WorkerApprovalRecordSentence,
  type WorkerApprovalRecordTone
} from '../../../../../../src/shared/orchestration/approvals/worker-approval-record'
import { readShellApprovalDetail } from '../../../../../../src/shared/agent-session/requests/prompts/agent-session-approval-shell-detail'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { RowBoundary } from '../../../../components/feedback/RowBoundary'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { pressedStyle, spacing, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { MobileAgentMessageOpenContext } from '../agent-messages/mobile-agent-message-context'
import { workerOpener } from '../../input/prompts/MobileNativeChatWorkerApproval'
import type { MobileWorkerApproval } from '../../input/prompts/use-mobile-worker-approvals'
import {
  EVENT_GLYPH_SIZE,
  MobileNativeChatEventName,
  MobileNativeChatEventRow
} from './MobileNativeChatEventRow'
import { MobileNativeChatUnreadableLine } from './MobileNativeChatUnreadableRow'
import {
  chatMetaType,
  MONO_SIZE,
  scaledType,
  stylesSheet as rowStylesSheet
} from './mobile-native-chat-message-styles'
import { stylesSheet as runStylesSheet } from '../mobile-automation-run-row-styles'
import { RECORD_SENTENCE_KEEP as KEEP, recordSentenceParts } from './native-chat-record-sentence'

type Placed = ReadonlyMap<string, readonly MobileWorkerApproval[]>

/** Keyed by message id: the closed worker prompts drawn after that message, oldest first. */
export const MobileWorkerApprovalReceiptsContext = createContext<Placed | null>(null)

const SEP = '\u0000'

/** Stable while no receipt changes the message it follows, so streaming text redraws none. */
export function useMobileWorkerApprovalReceiptPlacement(
  shown: {
    listMessages: readonly NativeChatMessage[]
    waitingRows: readonly { item: NativeChatMessage }[]
  },
  receipts: readonly MobileWorkerApproval[] | undefined
): Placed | null {
  const { listMessages, waitingRows } = shown
  const dated = useMemo(
    () =>
      receipts?.length
        ? receipts.map((entry) => ({
            key: entry.approval.approvalId,
            at: Date.parse(entry.askedAt ?? entry.at)
          }))
        : undefined,
    [receipts]
  )
  const anchors = dated
    ? anchorNativeChatTimedRows(
        {
          length: listMessages.length + waitingRows.length,
          at: (index) => listMessages[index] ?? waitingRows[index - listMessages.length]?.item
        },
        dated
      )
        // A conversation with no dated message has nowhere to place one.
        .flatMap(([key, messageId]) => (messageId ? [`${key}${SEP}${messageId}`] : []))
        .join(SEP + SEP)
    : ''
  return useMemo(() => {
    if (!anchors || !receipts) {
      return null
    }
    const byId = new Map(receipts.map((entry) => [entry.approval.approvalId, entry]))
    const placed = new Map<string, MobileWorkerApproval[]>()
    for (const pair of anchors.split(SEP + SEP)) {
      const [key = '', messageId = ''] = pair.split(SEP)
      const entry = byId.get(key)
      if (entry) {
        const group = placed.get(messageId)
        if (group) {
          group.push(entry)
        } else {
          placed.set(messageId, [entry])
        }
      }
    }
    return placed
  }, [anchors, receipts])
}

/** The receipts placed after this message, if any; a streamed update to the row redraws none. */
export const MobileNativeChatWorkerApprovalReceipts = memo(
  function MobileNativeChatWorkerApprovalReceipts({
    messageId,
    fontScale
  }: {
    messageId: string
    fontScale: number
  }): React.JSX.Element | null {
    const styles = useThemedStyles(stylesSheet)
    const rowStyles = useThemedStyles(rowStylesSheet)
    const entries = useContext(MobileWorkerApprovalReceiptsContext)?.get(messageId)
    return entries ? (
      <RowBoundary of={entries} fallback={<MobileNativeChatUnreadableLine fontScale={fontScale} />}>
        <View style={[rowStyles.row, styles.lines]}>
          {entries.map((entry) => (
            <WorkerApprovalReceipt
              key={entry.approval.approvalId}
              entry={entry}
              fontScale={fontScale}
            />
          ))}
        </View>
      </RowBoundary>
    ) : null
  }
)

const TONE_ICON: Record<WorkerApprovalRecordTone, typeof ShieldCheck> = {
  allowed: ShieldCheck,
  denied: ShieldX,
  open: ShieldQuestion,
  closed: ShieldMinus
}

function WorkerApprovalReceipt({
  entry,
  fontScale
}: {
  entry: MobileWorkerApproval
  fontScale: number
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const runStyles = useThemedStyles(runStylesSheet)
  const t = useMobileTranslation()
  const openWorker = workerOpener(useContext(MobileAgentMessageOpenContext), entry)
  const { approval } = entry
  const record = workerApprovalRecord(approval)
  const Icon = TONE_ICON[record.tone]
  const values = { tool: record.tool, task: entry.worker.label }
  const parts = recordSentenceParts(recordSentence(t, record.sentence), values)
  const { detail, tool } = approval.summary
  const command = detail
    ? (readShellApprovalDetail(detail, tool, undefined)?.command ?? detail)
    : null
  const text = chatMetaType(fontScale)
  const details =
    command || record.reason || openWorker ? (
      <>
        {record.reason ? (
          <Text selectable style={[styles.detail, text]}>
            <Text style={styles.label}>
              {record.reason.sentAsMessage
                ? t('chat.workerApproval.record.reasonSentAsMessage', 'Reason, sent as a message')
                : t('chat.workerApproval.record.coordinatorReason', "Coordinator's reason")}
              {': '}
            </Text>
            {record.reason.text}
          </Text>
        ) : null}
        {command ? (
          <Text selectable style={[styles.detail, styles.code, scaledType(MONO_SIZE, fontScale)]}>
            {command}
          </Text>
        ) : null}
        {openWorker ? (
          <Pressable
            accessibilityRole="link"
            onPress={openWorker}
            style={({ pressed }) => [runStyles.linkRow, pressed && pressedStyle]}
          >
            <Text style={[runStyles.link, text]}>
              {t('chat.workerApproval.openWorker', 'Open worker')}
            </Text>
          </Pressable>
        ) : null}
      </>
    ) : null
  return (
    <MobileNativeChatEventRow
      testID={`worker-approval-receipt:${approval.approvalId}`}
      icon={<Icon size={EVENT_GLYPH_SIZE} color={colors.textMuted} strokeWidth={2} />}
      label={parts.map((part) => part.text).join('')}
      timestamp={Date.parse(entry.at)}
      details={details}
      disclosureKey={`worker-approval:${approval.approvalId}`}
      fontScale={fontScale}
      wordsLines={2}
    >
      {parts.map((part) =>
        part.name ? (
          <MobileNativeChatEventName key={part.name}>{part.text}</MobileNativeChatEventName>
        ) : (
          part.text
        )
      )}
    </MobileNativeChatEventRow>
  )
}

function recordSentence(t: Translate, sentence: WorkerApprovalRecordSentence): string {
  switch (sentence) {
    case 'youAllowedFor':
      return t(
        'chat.workerApproval.record.youAllowedFor',
        'You allowed <tool>{{tool}}</tool> for <task>{{task}}</task>',
        KEEP
      )
    case 'youDeniedFor':
      return t(
        'chat.workerApproval.record.youDeniedFor',
        'You denied <tool>{{tool}}</tool> for <task>{{task}}</task>',
        KEEP
      )
    case 'coordinatorAllowed':
      return t(
        'chat.workerApproval.record.coordinatorAllowed',
        'Coordinator allowed <tool>{{tool}}</tool> for <task>{{task}}</task>',
        KEEP
      )
    case 'coordinatorDenied':
      return t(
        'chat.workerApproval.record.coordinatorDenied',
        'Coordinator denied <tool>{{tool}}</tool> for <task>{{task}}</task>',
        KEEP
      )
    case 'allowedInTerminal':
      return t(
        'chat.workerApproval.record.allowedInTerminal',
        '<tool>{{tool}}</tool> for <task>{{task}}</task> allowed in its terminal',
        KEEP
      )
    case 'deniedInTerminal':
      return t(
        'chat.workerApproval.record.deniedInTerminal',
        '<tool>{{tool}}</tool> for <task>{{task}}</task> denied in its terminal',
        KEEP
      )
    case 'allowedInChat':
      return t(
        'chat.workerApproval.record.allowedInChat',
        '<tool>{{tool}}</tool> for <task>{{task}}</task> allowed in its chat',
        KEEP
      )
    case 'deniedInChat':
      return t(
        'chat.workerApproval.record.deniedInChat',
        '<tool>{{tool}}</tool> for <task>{{task}}</task> denied in its chat',
        KEEP
      )
    case 'autoDenied':
      return t(
        'chat.workerApproval.record.timedOut',
        '<tool>{{tool}}</tool> for <task>{{task}}</task> timed out',
        KEEP
      )
    case 'waitsInTerminal':
      return t(
        'chat.workerApproval.record.waitsInTerminal',
        '<tool>{{tool}}</tool> for <task>{{task}}</task> waits in its terminal',
        KEEP
      )
    case 'workerEnded':
      return t(
        'chat.workerApproval.record.workerEnded',
        '<tool>{{tool}}</tool> for <task>{{task}}</task> closed: the worker ended',
        KEEP
      )
    case 'closedUnnamed':
      return t(
        'chat.workerApproval.record.closedUnnamed',
        '<tool>{{tool}}</tool> for <task>{{task}}</task> closed without a recorded answer',
        KEEP
      )
  }
}

const stylesSheet = themedStyleSheet((colors) => ({
  lines: { gap: spacing.sm },
  detail: { color: colors.textSecondary },
  label: { fontWeight: '600' },
  code: { fontFamily: typography.monoFamily }
}))
