import { MobileNativeChatGoalCheckNotice } from './MobileNativeChatGoalCheckNotice'
import * as Fallback from '../../../../../../src/shared/native-chat/transcript/notices/claude-model-fallback'
import {
  AGENT_ACCOUNT_NOT_MOVED_COPY,
  AGENT_ACCOUNT_SWITCH_COPY
} from '../../../../../../src/shared/native-chat/transcript/notices/agent-account-switch-notice'
import { MobileNativeChatPermissionNextMessageRow } from './MobileNativeChatPermissionNextMessageRow'
import { useContext, useId, useState } from 'react'
import { AlertCircle, AlertTriangle, CircleCheck, Info } from 'lucide-react-native'
import { MobileNativeChatInterruptedContinueButton } from './MobileNativeChatInterruptedContinueButton'
import {
  nativeChatNoticeBlock,
  nativeChatNoticeLook,
  type NativeChatNoticeTone
} from '../../../../../../src/shared/native-chat/transcript/notices/native-chat-notice'
import {
  isTextBlock,
  type NativeChatBlock
} from '../../../../../../src/shared/native-chat/native-chat-types'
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
  DIVIDER_CLASS,
  DIVIDER_RULE_CLASS,
  HAIRLINE_RULE,
  MobileNativeChatCompactionDivider,
  MobileNativeChatDivider
} from '../MobileNativeChatDivider'
import { INLINE_TEXT_SELECTION } from '../../../../platform/text-selection/inline-text-selection'
import { Text as Span, View } from '../../../../ui/primitives'
import { Text, type TextTone } from '../../../../ui/components/Text'
import { Button } from '../../../../ui/components/Button'
import { ICON_STROKE } from '../../../../ui/icon'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import type { UiColors } from '../../../../ui/theme/tokens'
import {
  HAIRLINE_BORDER,
  NOTICE_CARD_CLASS,
  NOTICE_TONE_CARD_CLASS,
  NOTICE_TONE_ICON
} from './mobile-native-chat-notice-styles'
import { nativeChatNoticeCopy } from './native-chat-notice-copy'
import { MobileNativeChatHostStatusRow } from './MobileNativeChatHostStatusRow'
import { noticeLineText } from './native-chat-notice-line-text'
import { nativeChatNoticeSignIn } from './native-chat-notice-sign-in'
import { nativeChatReviewNoticeSummary } from './native-chat-review-notice-copy'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { mobileNativeChatBotCard } from '../bot-cards/mobile-native-chat-bot-cards'
import { NATIVE_CHAT_STOPPED_BEFORE_START_PRESENTATION } from '../../../../../../src/shared/native-chat/transcript/pending-sends/native-chat-stopped-before-start'
import { zoomedText } from '../messages/mobile-native-chat-message-styles'
import { MobileNativeChatOwnedScrollView } from '../viewport/MobileNativeChatOwnedScrollView'
import {
  TOOL_CODE_BOX_CLASS,
  TOOL_CODE_BOX_EDGE,
  TOOL_CODE_SCROLL,
  TOOL_CODE_SCROLL_CONTENT
} from '../tool-results/mobile-native-chat-tool-styles'
import { MobileNativeChatUsageLimitRow } from './MobileNativeChatUsageLimitStatus'
import { MobileAntigravityVerificationAction } from './MobileAntigravityVerificationAction'
import { MobileNativeChatNoticeDisclosure } from './MobileNativeChatNoticeDisclosure'
import { NATIVE_CHAT_GOAL_CHECK_SUMMARY } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-thread-goal-rows'

function toneColor(colors: UiColors, tone: NativeChatNoticeTone): string {
  return { warning: colors.warningText, error: colors.dangerText, notice: colors.mutedForeground }[
    tone
  ]
}

function toneText(tone: NativeChatNoticeTone): TextTone {
  switch (tone) {
    case 'warning':
      return 'warning'
    case 'error':
      return 'danger'
    case 'notice':
      return 'muted'
  }
}

// Render system notices separately so they cannot read as the agent’s own prose.
export function MobileNativeChatNoticeRow({
  blocks,
  fontScale,
  onLongPress,
  cardId,
  timestamp
}: {
  blocks: readonly NativeChatBlock[]
  fontScale: number
  onLongPress?: () => void
  /** The row's message id, for a bot card's fold and answer. */
  cardId?: string
  timestamp?: number | null
}): React.JSX.Element | null {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const [expanded, setExpanded] = useState(false)
  const detailId = useId()
  const copy = nativeChatNoticeCopy(t)
  const names = useContext(MobileNativeChatNoticeContext)
  const openForkSource = useContext(MobileNativeChatForkedFromContext)
  const notice = nativeChatNoticeBlock(blocks)
  const aside = zoomedText('body', fontScale)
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
    const text = blocks
      .filter(isTextBlock)
      .map((block) => block.text)
      .join('\n')
    return text ? (
      <Text selectable={INLINE_TEXT_SELECTION} variant="body" tone="muted" style={aside}>
        {text}
      </Text>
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
  const look = nativeChatNoticeLook(notice)
  const lineText = noticeLineText(notice, names, t)
  const failure = readWholeAgentSessionFailureFact(notice.failure)
  const failureDetail = agentSessionFailureDetailText(failure)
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
  const reviewed = look.kind === 'settled-permission' || look.kind === 'auto-review-denied'
  const diagnosticText = reviewed ? notice.text : detail
  const payload = notice.providerFrame?.payload
  const diagnosticBody = (
    <View className={TOOL_CODE_BOX_CLASS} style={TOOL_CODE_BOX_EDGE}>
      <MobileNativeChatOwnedScrollView
        positionKey={detailId}
        style={TOOL_CODE_SCROLL}
        contentContainerStyle={TOOL_CODE_SCROLL_CONTENT}
        nestedScrollEnabled
        keyboardShouldPersistTaps="handled"
      >
        <Text
          selectable={INLINE_TEXT_SELECTION}
          variant="mono"
          tone={
            look.kind === 'settled-permission'
              ? toneText(look.tone)
              : look.kind === 'auto-review-denied'
                ? 'warning'
                : 'foreground'
          }
          style={zoomedText('mono', fontScale)}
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
    </View>
  )
  switch (look.kind) {
    case 'auto-review-denied':
    case 'settled-permission': {
      const summary = nativeChatReviewNoticeSummary(look, names.agentName ?? look.agent, t)
      return (
        <View>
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
      return <MobileNativeChatDivider label={copy[look.label]} />
    case 'compaction':
      return <MobileNativeChatCompactionDivider look={look} failureText={lineText} />
    case 'harness-switched':
      return <MobileNativeChatDivider label={notice.text} />
    case 'forked-from': {
      const { sourceName, sourceSessionId } = look
      return (
        // No label on the row: it would replace the text and hide the source link from screen readers.
        <View className={DIVIDER_CLASS}>
          <View className={DIVIDER_RULE_CLASS} style={HAIRLINE_RULE} />
          <Text variant="caption" tone="muted">
            {copy.forkedFrom}{' '}
            {openForkSource ? (
              <Span
                accessibilityRole="link"
                className="underline"
                onPress={() => openForkSource(sourceSessionId)}
              >
                {sourceName}
              </Span>
            ) : (
              sourceName
            )}
          </Text>
          <View className={DIVIDER_RULE_CLASS} style={HAIRLINE_RULE} />
        </View>
      )
    }
    case 'command-output':
      return (
        <Text
          selectable={INLINE_TEXT_SELECTION}
          variant="mono"
          style={zoomedText('mono', fontScale)}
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
          onLongPress={onLongPress}
        />
      )
    case 'account-switch':
      return (
        <Text selectable={INLINE_TEXT_SELECTION} variant="body" tone="muted" style={aside}>
          {'reason' in look
            ? t('chat.notice.accountNotMoved', AGENT_ACCOUNT_NOT_MOVED_COPY, {
                to: look.to,
                reason: look.reason
              })
            : t('chat.notice.accountSwitch', AGENT_ACCOUNT_SWITCH_COPY, {
                from: look.from,
                to: look.to
              })}
        </Text>
      )
    case 'permission-next-message':
      return <MobileNativeChatPermissionNextMessageRow notice={look} fontScale={fontScale} />
    case 'model-fallback':
      return (
        <Text selectable={INLINE_TEXT_SELECTION} variant="body" tone="muted" style={aside}>
          {t(
            'chat.notice.modelFallback',
            Fallback.CLAUDE_MODEL_FALLBACK_COPY,
            Fallback.claudeModelFallbackLabels(look)
          )}
        </Text>
      )
    case 'plan':
      return (
        <View className={NOTICE_CARD_CLASS} style={HAIRLINE_BORDER}>
          <Text variant="subhead" weight="semibold">
            {copy.plan}
          </Text>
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
        <Text selectable={INLINE_TEXT_SELECTION} variant="body" tone="muted" style={aside}>
          {notice.presentation === NATIVE_CHAT_STOPPED_BEFORE_START_PRESENTATION
            ? t('chat.notice.stoppedManually', 'Stopped manually')
            : lineText}
        </Text>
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
      const continuation = names.continuation
      const continueOffered =
        continuation !== undefined &&
        notice.orcaStop?.turnItemId !== undefined &&
        notice.orcaStop.turnItemId === continuation.offeredTurnItemId
      const content = (
        <View className={look.tone ? 'flex-1' : undefined}>
          <Text
            selectable={INLINE_TEXT_SELECTION}
            variant="body"
            tone={look.tone ? toneText(muted ? 'notice' : look.tone) : 'foreground'}
            style={zoomedText('body', fontScale)}
          >
            {shownText}
          </Text>
          {continueOffered ? (
            <MobileNativeChatInterruptedContinueButton onPress={continuation.continueNow} />
          ) : signIn ? (
            <Button
              size="sm"
              label={t('chat.notice.signIn', 'Sign in')}
              accessibilityHint={signIn.hint}
              onPress={signIn.onPress}
              className="mt-2 self-start"
            />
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
        <View
          className={muted ? 'flex-row items-start gap-2' : NOTICE_TONE_CARD_CLASS}
          style={muted ? undefined : HAIRLINE_BORDER}
        >
          <Icon
            size={16 * fontScale}
            color={toneColor(colors, muted ? 'notice' : look.tone)}
            strokeWidth={ICON_STROKE}
            style={NOTICE_TONE_ICON}
          />
          {content}
        </View>
      )
    }
  }
}
