import { MobileNativeChatGoalCheckNotice } from './MobileNativeChatGoalCheckNotice'
import { mobileTuiAgentLabel } from '../../../../agents/mobile-tui-agents'
import { ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED } from '../../../../../../src/shared/agent-accounts/antigravity/antigravity-launch-messages'
import * as Fallback from '../../../../../../src/shared/native-chat/transcript/notices/claude-model-fallback'
import * as CodexReroute from '../../../../../../src/shared/native-chat/transcript/notices/codex-model-reroute'
import {
  AGENT_ACCOUNT_NOT_MOVED_COPY,
  AGENT_ACCOUNT_SWITCH_COPY
} from '../../../../../../src/shared/native-chat/transcript/notices/agent-account-switch-notice'
import { MobileNativeChatPermissionNextMessageRow } from './MobileNativeChatPermissionNextMessageRow'
import { useContext, useId, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { AlertCircle, AlertTriangle, CircleCheck, Info } from 'lucide-react-native'
import { MobileNativeChatInterruptedContinueButton } from './MobileNativeChatInterruptedContinueButton'
import {
  nativeChatNoticeBlock,
  nativeChatNoticeLook,
  type NativeChatNoticeTone
} from '../../../../../../src/shared/native-chat/transcript/notices/native-chat-notice'
import type * as Chat from '../../../../../../src/shared/native-chat/native-chat-types'
import { readWholeAgentSessionFailureFact } from '../../../../../../src/shared/agent-session/failures/agent-session-failure'
import { isAgentSessionSetupFailureKind } from '../../../../../../src/shared/agent-session/failures/agent-session-visible-failures'
import { agentSessionFailureDetailText } from '../../../../../../src/shared/agent-session/failures/agent-session-failure-quoted-detail'
import {
  MobileNativeChatForkedFromContext,
  MobileNativeChatNoticeContext
} from './mobile-native-chat-notice-context'
import { MobileNativeChatMarkdown } from '../message-content/MobileNativeChatMarkdown'
import { MobileNativeChatAutomationResultRow } from '../MobileNativeChatAutomationResultRow'
import {
  MobileNativeChatAutomaticSwitchDivider,
  MobileNativeChatCompactionDivider,
  MobileNativeChatDivider,
  mobileNativeChatDividerStylesSheet
} from '../MobileNativeChatDivider'
import { INLINE_TEXT_SELECTION } from '../../../../platform/text-selection/inline-text-selection'
import type { MobilePalette } from '../../../../theme/mobile-theme'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { mobileNativeChatNoticeStylesSheet } from './mobile-native-chat-notice-styles'
import { MobileNativeChatToneIcon } from './MobileNativeChatToneIcon'
import { nativeChatNoticeCopy } from './native-chat-notice-copy'
import { MobileNativeChatHostStatusRow } from './MobileNativeChatHostStatusRow'
import { noticeDetailText, noticeLineText, quietNoticeText } from './native-chat-notice-line-text'
import { nativeChatHostDetailText } from './native-chat-host-detail-text'
import { nativeChatNoticeSignIn } from './native-chat-notice-sign-in'
import { nativeChatReviewNoticeSummary } from './native-chat-review-notice-copy'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { mobileNativeChatBotCard } from '../bot-cards/mobile-native-chat-bot-cards'
import { NATIVE_CHAT_STOPPED_BEFORE_START_PRESENTATION } from '../../../../../../src/shared/native-chat/transcript/pending-sends/native-chat-stopped-before-start'
import { MONO_SIZE, TEXT_SIZE, scaledType } from '../messages/mobile-native-chat-message-styles'
import { MobileNativeChatOwnedScrollView } from '../viewport/MobileNativeChatOwnedScrollView'
import { toolStylesSheet } from '../tool-results/mobile-native-chat-tool-styles'
import { MobileNativeChatUsageLimitRow } from './MobileNativeChatUsageLimitStatus'
import { MobileAntigravityVerificationAction } from './MobileAntigravityVerificationAction'
import { MobileNativeChatQuietNotice } from './MobileNativeChatQuietNotice'
import { MobileNativeChatNoticeDisclosure } from './MobileNativeChatNoticeDisclosure'
import { sheetPrimaryButtonStylesSheet } from '../../../../components/sheets/SheetPrimaryButton'
import { NATIVE_CHAT_GOAL_CHECK_SUMMARY } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-thread-goal-rows'

function toneColor(colors: MobilePalette, tone: NativeChatNoticeTone): string {
  return { warning: colors.statusAmber, error: colors.statusRed, notice: colors.textMuted }[tone]
}

// Render system notices separately so they cannot read as the agent’s own prose.
export function MobileNativeChatNoticeRow({
  blocks,
  fontScale,
  onLongPress,
  cardId,
  timestamp
}: {
  blocks: readonly Chat.NativeChatBlock[]
  fontScale: number
  onLongPress?: () => void
  /** The row's message id, for a bot card's fold and answer. */
  cardId?: string
  timestamp?: number | null
}): React.JSX.Element | null {
  const colors = useMobileColors()
  const styles = useThemedStyles(mobileNativeChatNoticeStylesSheet)
  const toolStyles = useThemedStyles(toolStylesSheet)
  const mobileNativeChatDividerStyles = useThemedStyles(mobileNativeChatDividerStylesSheet)
  const sheetPrimaryButtonStyles = useThemedStyles(sheetPrimaryButtonStylesSheet)
  const t = useMobileTranslation()
  const [expanded, setExpanded] = useState(false)
  const detailId = useId()
  const copy = nativeChatNoticeCopy(t)
  const names = useContext(MobileNativeChatNoticeContext)
  const openForkSource = useContext(MobileNativeChatForkedFromContext)
  const notice: Chat.NativeChatDisplayTextBlock | undefined = nativeChatNoticeBlock(blocks)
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
    fontScale
  })
  if (botCard) {
    return botCard
  }
  const look = nativeChatNoticeLook(notice, cardId)
  const lineText = noticeLineText(notice, names, t)
  const failure = readWholeAgentSessionFailureFact(notice.failure)
  // Built before sign-in, so a finished Sign in clears it like any failure's detail.
  const failureDetail = noticeDetailText(notice, agentSessionFailureDetailText(failure), names, t)
  // A setup failure a later successful turn resolved reads as history: muted, with no action.
  const failureId = notice.restartFailureId ?? cardId
  const resolved =
    isAgentSessionSetupFailureKind(failure?.kind) &&
    failureId !== undefined &&
    names.unresolvedFailureRows?.has(failureId) === false
  const { signIn, shownText, detail, signedIn } = nativeChatNoticeSignIn({
    failure: failure?.kind === 'notSignedIn' && !resolved ? failure : null,
    rowId: failureId,
    names,
    lineText,
    failureDetail: resolved && notice.restartFailureId ? undefined : failureDetail,
    t
  })
  const muted = resolved || signedIn
  const reviewed = look.kind === 'settled-permission' || look.kind === 'auto-review-denied'
  const diagnosticText = reviewed ? notice.text : detail && nativeChatHostDetailText(detail, t)
  const payload = notice.providerFrame?.payload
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
          look.kind === 'settled-permission' && { color: toneColor(colors, look.tone) },
          look.kind === 'auto-review-denied' && { color: toneColor(colors, 'warning') }
        ]}
      >
        {diagnosticText}
        {diagnosticText && payload ? '\n\n' : ''}
        {payload?.truncated
          ? `${t(
              'chat.notice.truncatedResponse',
              'Provider response truncated (original size: {{bytes}} bytes).',
              { bytes: payload.byteLength }
            )}\n`
          : ''}
        {payload?.head}
      </Text>
    </MobileNativeChatOwnedScrollView>
  )
  switch (look.kind) {
    case 'auto-review-denied':
    case 'settled-permission': {
      const summary = nativeChatReviewNoticeSummary(look, names.agentName ?? look.agent, t)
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
      return (
        <MobileNativeChatDivider
          label={t('chat.notice.harnessSwitched', 'Switched from {{from}} to {{to}}', {
            from: mobileTuiAgentLabel(look.fromAgent),
            to: mobileTuiAgentLabel(look.toAgent)
          })}
          fontScale={fontScale}
        />
      )
    case 'automatic-switch':
      return <MobileNativeChatAutomaticSwitchDivider look={look} fontScale={fontScale} />
    case 'forked-from': {
      const { sourceName, sourceSessionId } = look
      return (
        // No label on the row: it would replace the text and hide the source link from screen readers.
        <View style={mobileNativeChatDividerStyles.divider}>
          <View style={mobileNativeChatDividerStyles.rule} />
          <Text style={mobileNativeChatDividerStyles.dividerLabel}>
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
          <View style={mobileNativeChatDividerStyles.rule} />
        </View>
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
          {'reason' in look
            ? t('chat.notice.accountNotMoved', AGENT_ACCOUNT_NOT_MOVED_COPY, {
                to: look.to,
                reason:
                  look.reason === ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED
                    ? t(
                        'chat.notice.antigravityNativeAccountChanged',
                        ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED
                      )
                    : look.reason
              })
            : t('chat.notice.accountSwitch', AGENT_ACCOUNT_SWITCH_COPY, {
                from: look.from,
                to: look.to
              })}
        </MobileNativeChatQuietNotice>
      )
    case 'permission-next-message':
      return <MobileNativeChatPermissionNextMessageRow notice={look} fontScale={fontScale} />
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
    case 'plan':
      return (
        <View style={styles.card}>
          <Text style={styles.planTitle}>{copy.plan}</Text>
          <MobileNativeChatMarkdown
            content={notice.text}
            rangeSelectable
            textScale={fontScale}
            onLongPress={onLongPress}
          />
        </View>
      )
    case 'aside':
      return (
        <MobileNativeChatQuietNotice {...quiet}>
          {notice.presentation === NATIVE_CHAT_STOPPED_BEFORE_START_PRESENTATION
            ? t('chat.notice.stoppedManually', 'Stopped manually')
            : lineText}
        </MobileNativeChatQuietNotice>
      )
    case 'line': {
      if (failure?.kind === 'usageLimitReached') {
        return (
          <MobileNativeChatUsageLimitRow
            notice={notice}
            text={lineText}
            fontScale={fontScale}
            onLongPress={onLongPress}
            details={detail || payload ? diagnosticBody : null}
          />
        )
      }
      const textStyle = [
        styles.line,
        scaledType(TEXT_SIZE, fontScale),
        look.tone && { color: toneColor(colors, muted ? 'notice' : look.tone) }
      ]
      const continuation = names.continuation
      const continueOffered =
        continuation !== undefined &&
        notice.orcaStop?.turnItemId !== undefined &&
        notice.orcaStop.turnItemId === continuation.offeredTurnItemId
      const content = (
        <View style={look.tone ? styles.toneText : styles.onTextColumn}>
          {look.tone ? (
            <Text selectable={INLINE_TEXT_SELECTION} style={textStyle}>
              {shownText}
            </Text>
          ) : (
            <MobileNativeChatQuietNotice {...quiet} indented={false}>
              {shownText}
            </MobileNativeChatQuietNotice>
          )}
          {continueOffered ? (
            <MobileNativeChatInterruptedContinueButton onPress={continuation.continueNow} />
          ) : signIn ? (
            <Pressable
              accessibilityRole="button"
              accessibilityHint={signIn.hint}
              onPress={signIn.onPress}
              style={({ pressed }) => [
                sheetPrimaryButtonStyles.button,
                styles.action,
                pressed && sheetPrimaryButtonStyles.pressed
              ]}
            >
              <Text style={sheetPrimaryButtonStyles.label}>
                {t('chat.notice.signIn', 'Sign in')}
              </Text>
            </Pressable>
          ) : !muted ? (
            <MobileAntigravityVerificationAction
              notice={notice}
              tone={look.tone}
              agentName={names.agentName}
              fontScale={fontScale}
            />
          ) : null}
          {detail || payload ? (
            <View>
              <MobileNativeChatNoticeDisclosure
                summary={t('pullRequest.markdownBlocks.details', 'Details')}
                expanded={expanded}
                fontScale={fontScale}
                onPress={() => setExpanded((open) => !open)}
                onLongPress={onLongPress}
              />
              {expanded ? diagnosticBody : null}
            </View>
          ) : null}
        </View>
      )
      if (!look.tone) {
        return content
      }
      const Icon = signedIn
        ? CircleCheck
        : look.tone === 'warning'
          ? AlertTriangle
          : look.tone === 'error'
            ? AlertCircle
            : Info
      return (
        <View style={muted ? styles.toneCard : [styles.card, styles.toneCard, styles.toneFill]}>
          <MobileNativeChatToneIcon
            icon={Icon}
            color={toneColor(colors, muted ? 'notice' : look.tone)}
            fontScale={fontScale}
          />
          {content}
        </View>
      )
    }
  }
}
