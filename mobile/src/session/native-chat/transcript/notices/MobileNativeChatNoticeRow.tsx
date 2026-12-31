import { MobileNativeChatGoalCheckNotice } from './MobileNativeChatGoalCheckNotice'
import * as Fallback from '../../../../../../src/shared/native-chat/transcript/notices/claude-model-fallback'
import * as CodexReroute from '../../../../../../src/shared/native-chat/transcript/notices/codex-model-reroute'
import { MobileNativeChatBotOfflineSkillsRow } from './MobileNativeChatBotOfflineSkillsRow'
import { MobileNativeChatPermissionNextMessageRow } from './MobileNativeChatPermissionNextMessageRow'
import { useContext, useId, useState } from 'react'
import { Text, View } from 'react-native'
import { AlertCircle, AlertTriangle, CircleCheck, GitFork, Info, Play } from 'lucide-react-native'
import {
  nativeChatNoticeBlock,
  nativeChatNoticeLook,
  type NativeChatNoticeTone
} from '../../../../../../src/shared/native-chat/transcript/notices/native-chat-notice'
import type { NativeChatBlock } from '../../../../../../src/shared/native-chat/native-chat-types'
import { readWholeAgentSessionFailureFact } from '../../../../../../src/shared/agent-session/failures/agent-session-failure'
import { isAgentSessionSetupFailureKind } from '../../../../../../src/shared/agent-session/failures/agent-session-visible-failures'
import {
  MobileNativeChatForkedFromContext,
  MobileNativeChatNoticeContext,
  type MobileNativeChatNoticeView
} from './mobile-native-chat-notice-context'
import { MobileNativeChatMarkdown } from '../message-content/MobileNativeChatMarkdown'
import { MobileNativeChatChecklist } from '../../input/tasks/MobileNativeChatTaskList'
import {
  planDocumentChecklist,
  planStepLabelMarkdown
} from '../../../../../../src/shared/native-chat/input/task-lists/native-chat-plan-checklist'
import { MobileNativeChatAutomationResultRow } from '../MobileNativeChatAutomationResultRow'
import {
  DIVIDER_GLYPH,
  MobileNativeChatAutomaticSwitchDivider,
  MobileNativeChatCompactionDivider,
  MobileNativeChatDivider,
  MobileNativeChatHarnessSwitchedDivider,
  mobileNativeChatDividerStylesSheet
} from '../MobileNativeChatDivider'
import { INLINE_TEXT_SELECTION } from '../../../../platform/text-selection/inline-text-selection'
import type { MobilePalette } from '../../../../theme/mobile-theme'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { mobileNativeChatNoticeStylesSheet } from './mobile-native-chat-notice-styles'
import { nativeChatAccountSwitchNoticeText } from './native-chat-account-switch-notice-text'
import { nativeChatNoticeCopy } from './native-chat-notice-copy'
import { ownCliTooOld } from '../../../../../../src/shared/agent-session/failures/agent-session-model-failure-words'
import { MobileNativeChatModelCliTooOldCard } from './MobileNativeChatModelCliTooOldCard'
import { MobileNativeChatHostStatusRow } from './MobileNativeChatHostStatusRow'
import { agentSessionWriteNoticeParts } from '#shared/agent-session/failures/agent-session-refusal-notice'
import { mobileAgentSessionWriteNoticeText } from '../../agent-session/agent-session-write-notice-copy'
import { noticeWords, quietNoticeText } from './native-chat-notice-line-text'
import { nativeChatHostDetailText } from './native-chat-host-detail-text'
import { nativeChatNoticeSignIn } from './native-chat-notice-sign-in'
import { nativeChatReviewNoticeSummary } from './native-chat-review-notice-copy'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { mobileNativeChatBotCard } from '../bot-cards/mobile-native-chat-bot-cards'
import { NATIVE_CHAT_STOPPED_BEFORE_START_PRESENTATION } from '../../../../../../src/shared/native-chat/transcript/pending-sends/native-chat-stopped-before-start'
import {
  chatMetaType,
  chatRowType,
  MONO_SIZE,
  scaledType
} from '../messages/mobile-native-chat-message-styles'
import { MobileNativeChatOwnedScrollView } from '../viewport/MobileNativeChatOwnedScrollView'
import { toolStylesSheet } from '../tool-results/mobile-native-chat-tool-styles'
import { MobileNativeChatUsageLimitCard } from './MobileNativeChatUsageLimitStatus'
import { antigravityVerificationAction } from './antigravity-verification-action'
import { MobileNativeChatNoticeCard } from './MobileNativeChatNoticeCard'
import { MobileNativeChatQuietNotice } from './MobileNativeChatQuietNotice'
import { MobileNativeChatBotNotice, mobileNativeChatIsBotNotice } from './MobileNativeChatBotNotice'
import { MobileNativeChatNoticeDisclosure } from './MobileNativeChatNoticeDisclosure'
import { MobileNativeChatSessionDivider } from './MobileNativeChatSessionDivider'
import { mobileNativeChatSessionContinuation } from './mobile-native-chat-boundary-notice'
import { NATIVE_CHAT_GOAL_CHECK_SUMMARY } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-thread-goal-rows'

function toneColor(colors: MobilePalette, tone: NativeChatNoticeTone): string {
  return { warning: colors.statusAmber, error: colors.statusRed, notice: colors.textMuted }[tone]
}

/** Retry, only on the line of the message it sends again. */
function rejectedSendRetryAction(
  { continuation, toast }: MobileNativeChatNoticeView,
  cardId: string | undefined,
  t: Translate
) {
  const retry = continuation?.rejectedSendRetry
  if (!retry || retry.cardId !== cardId) {
    return null
  }
  return {
    label: t('common.retry', 'Retry'),
    disabled: retry.asking,
    onPress: () =>
      void retry.retryNow().then((failure) => {
        if (failure) {
          const parts = agentSessionWriteNoticeParts(failure, 'send', { retryControl: true })
          toast?.(mobileAgentSessionWriteNoticeText(parts, t))
        }
      })
  }
}

// Render system notices separately so they cannot read as the agent’s own prose.
export function MobileNativeChatNoticeRow({
  blocks,
  fontScale,
  onLongPress,
  cardId,
  timestamp,
  unsentMessage
}: {
  blocks: readonly NativeChatBlock[]
  fontScale: number
  onLongPress?: () => void
  /** The row's message id, for a bot card's fold and answer. */
  cardId?: string
  timestamp?: number | null
  /** The person's message this failure answers wasn't sent; `said` when the line under it says so. */
  unsentMessage?: 'said' | 'unsaid'
}): React.JSX.Element | null {
  const colors = useMobileColors()
  const styles = useThemedStyles(mobileNativeChatNoticeStylesSheet)
  const toolStyles = useThemedStyles(toolStylesSheet)
  const mobileNativeChatDividerStyles = useThemedStyles(mobileNativeChatDividerStylesSheet)
  const t = useMobileTranslation()
  const [expanded, setExpanded] = useState(false)
  const detailId = useId()
  const copy = nativeChatNoticeCopy(t)
  const names = useContext(MobileNativeChatNoticeContext)
  const openForkSource = useContext(MobileNativeChatForkedFromContext)
  const notice = nativeChatNoticeBlock(blocks)
  const quiet = { fontScale, onLongPress, disclosureKey: cardId && `notice:${cardId}` }
  if (notice?.presentation === NATIVE_CHAT_GOAL_CHECK_SUMMARY) {
    return (
      <MobileNativeChatGoalCheckNotice
        text={notice.text}
        fontScale={fontScale}
        onLongPress={onLongPress}
      />
    )
  }

  if (!notice) {
    const text = quietNoticeText(blocks, t)
    return text ? (
      <MobileNativeChatQuietNotice {...quiet}>{text}</MobileNativeChatQuietNotice>
    ) : null
  }
  if (notice.automationResult) {
    return (
      <MobileNativeChatAutomationResultRow
        note={notice.automationResult}
        cleared={notice.automationResultCleared === true}
        fontScale={fontScale}
      />
    )
  }
  const botCard = mobileNativeChatBotCard(notice, {
    cardId: cardId ?? '',
    timestamp: timestamp ?? null,
    fallback: notice.text,
    fontScale,
    onLongPress
  })
  if (botCard) {
    return botCard
  }
  if (mobileNativeChatIsBotNotice(notice)) {
    return <MobileNativeChatBotNotice notice={notice} fontScale={fontScale} />
  }
  const look = nativeChatNoticeLook(notice, cardId)
  const retryAction = rejectedSendRetryAction(names, cardId, t)
  const {
    text: lineText,
    details: failureDetail,
    startCard
  } = noticeWords(notice, names, unsentMessage, t, retryAction !== null)
  const failure = readWholeAgentSessionFailureFact(notice.failure)
  const tooOld = ownCliTooOld(failure)
  if (tooOld) {
    return <MobileNativeChatModelCliTooOldCard {...{ tooOld, names, fontScale, onLongPress }} />
  }
  // A setup failure a later successful turn resolved reads as history: muted, with no action.
  const resolved =
    isAgentSessionSetupFailureKind(failure?.kind) &&
    cardId !== undefined &&
    names.unresolvedFailureRows !== undefined &&
    !names.unresolvedFailureRows.has(cardId)
  const { signIn, shownText, detail, signedIn } = nativeChatNoticeSignIn({
    failure: failure?.kind === 'notSignedIn' && !resolved ? failure : null,
    rowId: cardId,
    names,
    lineText,
    failureDetail,
    t
  })
  const muted = resolved || signedIn
  const reviewed =
    look.kind === 'settled-permission' ||
    look.kind === 'codex-notice' ||
    look.kind === 'auto-review-denied'
  const diagnosticText = reviewed ? notice.text : detail && nativeChatHostDetailText(detail, t)
  const payload = notice.providerFrame?.payload
  const payloadText = payload
    ? `${payload.truncated ? `${t('chat.notice.truncatedResponse', 'Provider response truncated (original size: {{bytes}} bytes).', { bytes: payload.byteLength })}\n` : ''}${payload.head}`
    : ''
  const diagnosticString = [diagnosticText, payloadText].filter(Boolean).join('\n\n')
  const diagnosticBody = (
    <MobileNativeChatOwnedScrollView
      positionKey={detailId}
      style={[toolStyles.codeBox, toolStyles.codeScroll]}
      nestedScrollEnabled
      keyboardShouldPersistTaps="handled"
    >
      <Text
        selectable={INLINE_TEXT_SELECTION}
        style={[
          toolStyles.codeText,
          scaledType(MONO_SIZE, fontScale),
          (look.kind === 'settled-permission' || look.kind === 'codex-notice') && {
            color: toneColor(colors, look.tone)
          },
          look.kind === 'auto-review-denied' && { color: toneColor(colors, 'warning') }
        ]}
      >
        {diagnosticString}
      </Text>
    </MobileNativeChatOwnedScrollView>
  )
  switch (look.kind) {
    case 'auto-review-denied':
    case 'codex-notice':
    case 'settled-permission': {
      const summary = nativeChatReviewNoticeSummary(look, look.agent, t)
      return (
        <View style={styles.onTextColumn}>
          <MobileNativeChatNoticeDisclosure
            summary={summary}
            expanded={expanded}
            fontScale={fontScale}
            onPress={() => setExpanded((open) => !open)}
            onLongPress={onLongPress}
          />
          {expanded ? diagnosticBody : null}
        </View>
      )
    }
    case 'divider':
      return <MobileNativeChatDivider label={copy[look.label]} fontScale={fontScale} />
    case 'compaction':
      return <MobileNativeChatCompactionDivider {...{ look, fontScale }} failureText={lineText} />
    case 'harness-switched':
      return <MobileNativeChatHarnessSwitchedDivider look={look} fontScale={fontScale} />
    case 'automatic-switch':
      return <MobileNativeChatAutomaticSwitchDivider look={look} fontScale={fontScale} />
    case 'forked-from': {
      const { sourceName, sourceSessionId } = look
      const divider = (
        // No label on the row: it would replace the text and hide the source link from screen readers.
        <View style={mobileNativeChatDividerStyles.divider}>
          <GitFork size={DIVIDER_GLYPH * fontScale} color={colors.textMuted} strokeWidth={2} />
          <Text
            style={[
              mobileNativeChatDividerStyles.dividerLabel,
              mobileNativeChatDividerStyles.besideGlyph,
              chatMetaType(fontScale)
            ]}
          >
            {copy.forkedFrom}{' '}
            {openForkSource ? (
              <Text
                accessibilityRole="link"
                style={styles.dividerLink}
                onPress={() => openForkSource(sourceSessionId)}
              >
                {sourceName}
              </Text>
            ) : (
              sourceName
            )}
          </Text>
        </View>
      )
      return look.sourceKeepsSchedules ? (
        <View style={mobileNativeChatDividerStyles.boundary}>
          {divider}
          <Text style={[mobileNativeChatDividerStyles.sub, chatMetaType(fontScale)]}>
            {copy.forkedFromSchedules}
          </Text>
        </View>
      ) : (
        divider
      )
    }
    case 'command-output':
      return (
        <Text
          selectable={INLINE_TEXT_SELECTION}
          style={[styles.commandOutput, scaledType(MONO_SIZE, fontScale, 5)]}
        >
          {notice.text}
        </Text>
      )
    case 'host-status':
      return (
        <MobileNativeChatHostStatusRow
          presentation={look.presentation}
          tone={notice.tone}
          fontScale={fontScale}
          names={names}
          disclosureKey={quiet.disclosureKey}
          onLongPress={onLongPress}
        />
      )
    case 'account-switch':
      return (
        <MobileNativeChatQuietNotice {...quiet}>
          {nativeChatAccountSwitchNoticeText(look, t)}
        </MobileNativeChatQuietNotice>
      )
    case 'hook':
      return (
        <MobileNativeChatQuietNotice {...quiet}>
          {t('chat.notice.hook', 'Hook: {{reason}}', { reason: look.reason })}
        </MobileNativeChatQuietNotice>
      )
    case 'permission-next-message':
      return <MobileNativeChatPermissionNextMessageRow notice={look} fontScale={fontScale} />
    case 'bot-offline-skills':
      return <MobileNativeChatBotOfflineSkillsRow notice={look} fontScale={fontScale} />
    case 'model-fallback':
      return (
        <MobileNativeChatQuietNotice {...quiet}>
          {look.provider === 'codex'
            ? t(
                'chat.notice.codexModelRerouted',
                CodexReroute.CODEX_MODEL_REROUTE_COPY,
                CodexReroute.codexModelRerouteLabels(look)
              )
            : t(
                'chat.notice.modelFallback',
                Fallback.CLAUDE_MODEL_FALLBACK_COPY,
                Fallback.claudeModelFallbackLabels(look)
              )}
        </MobileNativeChatQuietNotice>
      )
    case 'plan': {
      const checklist = planDocumentChecklist(notice.text)
      const planMarkdown = (content: string) => (
        <MobileNativeChatMarkdown
          content={content}
          rangeSelectable
          textScale={fontScale}
          onLongPress={onLongPress}
        />
      )
      return (
        <View style={styles.card}>
          <Text style={[styles.planTitle, chatRowType(fontScale)]}>{copy.plan}</Text>
          {checklist ? (
            <MobileNativeChatChecklist
              list={checklist}
              renderLabel={(text) => planMarkdown(planStepLabelMarkdown(text))}
              fontScale={fontScale}
            />
          ) : (
            planMarkdown(notice.text)
          )}
        </View>
      )
    }
    case 'pi-goal-event':
      return <MobileNativeChatQuietNotice {...quiet}>{notice.text}</MobileNativeChatQuietNotice>
    case 'aside':
      return (
        <MobileNativeChatQuietNotice {...quiet}>
          {notice.presentation === NATIVE_CHAT_STOPPED_BEFORE_START_PRESENTATION
            ? t('chat.notice.stoppedManually', 'Stopped manually')
            : lineText}
        </MobileNativeChatQuietNotice>
      )
    case 'line': {
      const session = mobileNativeChatSessionContinuation(failure?.kind)
      if (session) {
        return (
          <MobileNativeChatSessionDivider
            kind={session}
            agentName={names.agentName}
            sentence={lineText}
            timestamp={timestamp}
            fontScale={fontScale}
          />
        )
      }
      if (failure?.kind === 'usageLimitReached') {
        return (
          <MobileNativeChatUsageLimitCard
            notice={notice}
            fontScale={fontScale}
            onLongPress={onLongPress}
            details={detail || payload ? diagnosticBody : null}
          />
        )
      }
      const continuation = names.continuation
      const continueOffered =
        continuation !== undefined &&
        notice.orcaStop?.turnItemId !== undefined &&
        notice.orcaStop.turnItemId === continuation.offeredTurnItemId
      // A move says elsewhere why the reply stopped; only its Continue needs the row.
      if (notice.orcaStop?.cause === 'move' && !continueOffered) {
        return null
      }
      const verify = muted
        ? null
        : antigravityVerificationAction(notice, look.tone, names.agentName, t)
      const action = continueOffered
        ? {
            label: t('common.continue', 'Continue'),
            icon: Play,
            onPress: continuation.continueNow,
            accessibilityHint: t(
              'chat.interruptedContinue.explanation',
              'Continue, and the agent first checks whether its last step finished.'
            )
          }
        : signIn
          ? {
              label: t('chat.notice.signIn', 'Sign in'),
              onPress: signIn.onPress,
              accessibilityHint: signIn.hint
            }
          : (verify?.action ?? null)
      const lineTone = notice.orcaStop && startCard ? 'error' : look.tone
      const details = detail || payload ? diagnosticString : null
      if (!lineTone && !action && !details && !signedIn) {
        return <MobileNativeChatQuietNotice {...quiet}>{shownText}</MobileNativeChatQuietNotice>
      }
      return (
        <MobileNativeChatNoticeCard
          icon={
            signedIn
              ? CircleCheck
              : lineTone === 'warning'
                ? AlertTriangle
                : lineTone === 'error'
                  ? AlertCircle
                  : Info
          }
          tone={lineTone === 'error' ? 'red' : lineTone === 'warning' ? 'amber' : 'neutral'}
          muted={muted}
          text={shownText}
          action={action}
          lineAction={retryAction}
          actionNote={verify && action === verify.action ? verify.site : null}
          details={details}
          detailsOnly={startCard}
          fontScale={fontScale}
          onLongPress={onLongPress}
        />
      )
    }
  }
}
