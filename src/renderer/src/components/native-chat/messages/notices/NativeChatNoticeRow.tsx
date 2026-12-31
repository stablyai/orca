import { useChatMemberReason } from '@/lib/bots/use-bot-member-limit'
import { useContext } from 'react'
import { hostCopyStatusRowText } from '@/lib/host-copy/host-copy-text'
import { NativeChatGoalCheckNotice } from './NativeChatGoalCheckNotice'
import { NativeChatPiGoalEventRow } from './NativeChatPiGoalEventRow'
import { NativeChatInSubagentSheet } from '../../subagents/native-chat-subagent-sheet-context'
import { BotTidyUpLine } from '@/components/bots/soul-memory/BotTidyUpLine'
import { BotTurnedOffLine } from '@/components/bots/home-chat/BotTurnedOffLine'
import { nativeChatBotCard } from '../../native-chat-bot-cards'
import { nativeChatSwitchNoticeText } from './native-chat-switch-notice-text'
import { NativeChatPermissionNextMessageRow } from './NativeChatPermissionNextMessageRow'
import {
  isContinuedStop,
  joinedRestartFailure
} from '#shared/native-chat/transcript/continuation/native-chat-joined-restart-rows'
import { agentSessionRestartFailureDetails } from '#shared/agent-session/failures/agent-session-start-notice-words'
import { sayAgentSessionFailureTranslated } from '@/lib/agent-session/failure-text/agent-session-failure-words-text'
import { sayAgentSessionStartNoticeTranslated } from '@/lib/agent-session/failure-text/agent-session-start-failure-words-text'
import { structuredAgentSessionHostPlace } from '../../pane/ownership/use-structured-agent-session-host-label'
import { NativeChatPastLimitNotice, NativeChatProblemNotice } from './NativeChatProblemNotice'
import { NativeChatBotOfflineSkillsRow } from './NativeChatBotOfflineSkillsRow'
import { Globe, Notebook, Play } from 'lucide-react'
import { NativeChatForkedFromRow } from './NativeChatForkedFromRow'
import { NativeChatHookRow } from './NativeChatHookRow'
import { NativeChatHarnessSwitchedRow } from './NativeChatHarnessSwitchedRow'
import { NativeChatAutomaticSwitchRow } from '../reasoning/NativeChatSwitchingAccountsLine'
import { NativeChatAutoReviewDenialRow } from './NativeChatAutoReviewDenialRow'
import { NativeChatPullRequestEventLine } from './NativeChatPullRequestEventLine'
import { NativeChatEventRow } from '../events/NativeChatEventRow'
import { PULL_REQUEST_EVENT_PRESENTATION } from '../../../../../../shared/native-chat/transcript/notices/native-chat-pull-request-event'
import { NativeChatMarkdown } from '../../markdown/NativeChatMarkdown'
import { NativeChatChecklist } from '../../tools/tasks/NativeChatTaskList'
import * as PlanChecklist from '../../../../../../shared/native-chat/input/task-lists/native-chat-plan-checklist'
import { NativeChatCodeBlock } from '../../markdown/code/NativeChatCodeBlock'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { NativeChatTextBlock } from '../../../../../../shared/native-chat/native-chat-types'
import {
  NATIVE_CHAT_NOTICE_COPY,
  nativeChatNoticeLook,
  type NativeChatNoticeTone
} from '../../../../../../shared/native-chat/transcript/notices/native-chat-notice'
import {
  useNativeChatOrcaStopView,
  type NativeChatOrcaStopView
} from './native-chat-orca-stop-context'
import { nativeChatTranscriptUsageLimitTurnItemId } from '../../usage/native-chat-usage-limit-dock-state'
import { NativeChatInterruptedContinueButton } from '../../usage/NativeChatInterruptedContinue'
import { AGENT_SESSION_RESTART_CONTINUATION_NOTE } from '#shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'
import {
  nativeChatOrcaStopWords,
  nativeChatUnnamedServerText
} from './native-chat-orca-stop-words-text'
import { openBotSettings } from '@/lib/bots/settings/bot-settings-open'
import {
  BOT_CONTEXT_NOTE_COPY,
  type BotContextChange
} from '../../../../../../shared/bots/turns/bot-context-note'
import { NativeChatDividerRow } from '../../NativeChatDividerRow'
import { NativeChatCompactionNotice } from './NativeChatCompactionNotice'
import { NativeChatHostStatusLine, NativeChatModelCliTooOldCard } from './NativeChatHostStatusLine'
import { ownCliTooOld } from '#shared/agent-session/failures/agent-session-model-failure-words'
import * as Details from '../diagnostics/NativeChatProviderDetails'
import { NativeChatSetupButton } from '../../host-access/NativeChatSetupButton'
import {
  isNativeChatFailureRowResolved,
  isNativeChatSetupFailureKind,
  useNativeChatHostSetupView
} from '../../host-access/native-chat-host-setup'
import { readWholeAgentSessionFailureFact } from '../../../../../../shared/agent-session/failures/agent-session-failure'
import { NativeChatBotAnswerContext } from '../rows/native-chat-bot-answer-context'
import { nativeChatFailureNotice } from './native-chat-failure-notice-text'
import { nativeChatHostDetailText } from './native-chat-host-detail-text'
import { NativeChatTranscriptSignInNotice } from '../../host-access/NativeChatSignInRow'
import { nativeChatSignInHostWords } from '../../host-access/native-chat-sign-in-notice'
import { NATIVE_CHAT_GOAL_CHECK_SUMMARY } from '../../../../../../shared/native-chat/transcript/turns/native-chat-thread-goal-rows'
import { CODEX_BROWSER_COMPLETION_PRESENTATION } from '../../../../../../shared/agent-session/journal/codex-browser-completion'

const BOT_CONTEXT_WORDS: Record<BotContextChange, () => string> = {
  soul: () => translate('components.native-chat.botContext.soul', BOT_CONTEXT_NOTE_COPY.soul),
  memory: () => translate('components.native-chat.botContext.memory', BOT_CONTEXT_NOTE_COPY.memory)
}

function toneClass(tone: NativeChatNoticeTone): string {
  return tone === 'warning'
    ? 'text-chat-warning'
    : tone === 'error'
      ? 'text-destructive'
      : 'text-chat-foreground-faint'
}

function planMarkdown(content: string, rowKey?: string): React.JSX.Element {
  return (
    <NativeChatMarkdown
      rowKey={rowKey}
      content={content}
      variant="document"
      renderCodeBlock={NativeChatCodeBlock}
      className="text-sm text-chat-foreground"
      linkifyFilePaths
    />
  )
}

/** Retry, only on the card of the message it sends again. */
function rejectedSendRetryButton(
  { rejectedSendRetry: retry }: NativeChatOrcaStopView,
  messageId: string | undefined,
  t: ReturnType<typeof useTranslate>
): React.JSX.Element | undefined {
  return retry && retry.cardId === messageId ? (
    <Button
      type="button"
      size="toolbar"
      disabled={retry.asking}
      onClick={(event) =>
        retry.retryNow(event.currentTarget === event.currentTarget.ownerDocument.activeElement)
      }
    >
      {t('components.native-chat.queuedMessages.retry', 'Retry')}
    </Button>
  ) : undefined
}

export function NativeChatNoticeRow({
  block,
  messageId,
  timestamp = null,
  agentName,
  hostAgentName,
  suppressUsageLimitRow = true,
  unsentMessage
}: {
  block: NativeChatTextBlock
  /** The transcript row's message, so a plan's code blocks keep their wrap past the row's mount. */
  messageId?: string
  timestamp?: number | null
  agentName?: string
  /** The agent's English name as its host writes it; matches host words the shown label may not. */
  hostAgentName?: string
  /** Pure usage-limit rows live in the dock card; mixed-block system notices keep their full text. */
  suppressUsageLimitRow?: boolean
  /** The person's message this failure answers wasn't sent; `said` when the line under it says so. */
  unsentMessage?: 'said' | 'unsaid'
}): React.JSX.Element | null {
  const t = useTranslate()
  const inSubagentSheet = useContext(NativeChatInSubagentSheet)
  const inGroupRoom = useContext(NativeChatBotAnswerContext)
  const orcaStopView = useNativeChatOrcaStopView()
  const memberReason = useChatMemberReason()

  if (block.presentation === NATIVE_CHAT_GOAL_CHECK_SUMMARY) {
    return <NativeChatGoalCheckNotice text={block.text} />
  }

  if (block.presentation === CODEX_BROWSER_COMPLETION_PRESENTATION) {
    return (
      <NativeChatEventRow icon={<Globe aria-hidden className="size-3.5" />} timestamp={timestamp}>
        {block.text}
      </NativeChatEventRow>
    )
  }

  if (block.presentation === PULL_REQUEST_EVENT_PRESENTATION) {
    return (
      <NativeChatPullRequestEventLine block={block} messageId={messageId} timestamp={timestamp} />
    )
  }
  const look = nativeChatNoticeLook(block, messageId)
  if (look.kind === 'forked-from') {
    return <NativeChatForkedFromRow look={look} />
  }
  if (look.kind === 'harness-switched') {
    return <NativeChatHarnessSwitchedRow look={look} />
  }
  if (look.kind === 'automatic-switch') {
    return <NativeChatAutomaticSwitchRow look={look} />
  }
  if (look.kind === 'divider') {
    return (
      <NativeChatDividerRow
        label={t(
          'components.native-chat.notices.contextCleared',
          NATIVE_CHAT_NOTICE_COPY.contextCleared
        )}
      />
    )
  }
  if (look.kind === 'compaction') {
    return <NativeChatCompactionNotice look={look} agentName={agentName} />
  }
  if (look.kind === 'command-output') {
    // Why: command output is laid out in columns; proportional type breaks its grid.
    return (
      <pre className="whitespace-pre-wrap break-words font-mono text-xs text-chat-foreground">
        {block.text}
      </pre>
    )
  }
  const botCard = nativeChatBotCard(block, messageId ?? '', timestamp)
  if (botCard) {
    return botCard
  }
  if (block.tidyUp) {
    return <BotTidyUpLine note={block.tidyUp} />
  }
  if (block.lookAroundOff || block.tidyUpOff) {
    return <BotTurnedOffLine block={block} />
  }
  if (block.botContext) {
    const { botId, changed } = block.botContext
    const text = changed.map((change) => BOT_CONTEXT_WORDS[change]()).join(' · ')
    return (
      <NativeChatEventRow
        icon={<Notebook aria-hidden className="size-3.5" />}
        label={text}
        timestamp={timestamp}
        onOpen={
          memberReason
            ? undefined
            : () => openBotSettings(botId, changed.length === 1 ? changed[0] : undefined)
        }
      >
        {text}
      </NativeChatEventRow>
    )
  }
  if (look.kind === 'host-status') {
    return <NativeChatHostStatusLine presentation={look.presentation} tone={block.tone} />
  }
  if (look.kind === 'account-switch' || look.kind === 'model-fallback') {
    return (
      <p className="min-w-0 max-w-full select-text text-sm text-chat-foreground-faint [overflow-wrap:anywhere]">
        {nativeChatSwitchNoticeText(look, t)}
      </p>
    )
  }
  if (look.kind === 'hook') {
    return <NativeChatHookRow reason={look.reason} messageId={messageId} timestamp={timestamp} />
  }
  if (look.kind === 'permission-next-message') {
    return <NativeChatPermissionNextMessageRow look={look} />
  }
  if (look.kind === 'bot-offline-skills') {
    return <NativeChatBotOfflineSkillsRow notice={look} />
  }
  if (look.kind === 'plan') {
    const checklist = PlanChecklist.planDocumentChecklist(block.text)
    return (
      <Card className="gap-3 py-3 shadow-xs">
        <CardHeader className="px-4">
          <CardTitle className="text-sm">
            {t('components.native-chat.notices.plan', NATIVE_CHAT_NOTICE_COPY.plan)}
          </CardTitle>
        </CardHeader>
        <CardContent className="px-4 text-sm leading-relaxed text-foreground">
          {checklist ? (
            <NativeChatChecklist
              list={checklist}
              renderLabel={(text) => planMarkdown(PlanChecklist.planStepLabelMarkdown(text))}
            />
          ) : (
            planMarkdown(block.text, messageId === undefined ? undefined : `plan:${messageId}`)
          )}
        </CardContent>
      </Card>
    )
  }
  if (look.kind === 'pi-goal-event') {
    return (
      <NativeChatPiGoalEventRow
        event={look.event}
        fallbackText={block.text}
        messageId={messageId}
        timestamp={timestamp}
      />
    )
  }
  if (look.kind === 'auto-review-denied') {
    return (
      <NativeChatAutoReviewDenialRow denial={look.denial} agent={look.agent} itemId={messageId} />
    )
  }
  if (look.kind === 'settled-permission' || look.kind === 'codex-notice') {
    const { agent } = look
    const summary =
      look.kind === 'codex-notice'
        ? look.label === 'configuration'
          ? t(
              'components.native-chat.notices.configurationWarning',
              '{{agent}} configuration warning. View details.',
              { agent }
            )
          : t(
              'components.native-chat.notices.deprecationNotice',
              '{{agent}} deprecation notice. View details.',
              { agent }
            )
        : look.decision === 'approved'
          ? t(
              'components.native-chat.notices.safetyReviewApproved',
              '{{agent}} approved this action. View details.',
              { agent }
            )
          : look.decision === 'denied'
            ? t(
                'components.native-chat.notices.permissionDenied',
                '{{agent}} denied permission. View details.',
                { agent }
              )
            : t(
                'components.native-chat.notices.safetyReview',
                '{{agent}} reported a safety review warning. View details.',
                { agent }
              )
    const payload = block.providerFrame?.payload
    return (
      <Details.NativeChatDetailsDisclosure
        summary={summary}
        bodyClassName={toneClass(look.tone)}
        revealChevronOnHover
      >
        {block.text}
        {payload ? '\n\n' : ''}
        {payload?.truncated
          ? `${t(
              'components.native-chat.notices.truncatedResponse',
              'Provider response truncated (original size: {{bytes}} bytes).',
              { bytes: payload.byteLength }
            )}\n`
          : ''}
        {payload?.head}
      </Details.NativeChatDetailsDisclosure>
    )
  }
  const { orcaStop } = block
  const { hostLabel, remoteHost, continueAvailable, wslDistro } = orcaStopView
  // A paired server with no name to show is still a remote server; its id is not a name.
  const machine = hostLabel ?? (remoteHost ? nativeChatUnnamedServerText() : null)
  const continueOffered =
    orcaStop?.turnItemId !== undefined && orcaStop.turnItemId === orcaStopView.offeredTurnItemId
  // A move says elsewhere why the reply stopped; only its Continue needs the row.
  if (orcaStop?.cause === 'move' && !continueOffered) {
    return null
  }
  const failure = readWholeAgentSessionFailureFact(block.failure)
  const tooOld = ownCliTooOld(failure)
  if (tooOld) {
    return <NativeChatModelCliTooOldCard tooOld={tooOld} />
  }
  const restartFailure = orcaStop ? joinedRestartFailure(block) : undefined
  const stopWords = orcaStop
    ? nativeChatOrcaStopWords(
        { cause: orcaStop.cause, continued: isContinuedStop(block) },
        { machine, remoteHost, continueAvailable },
        t
      )
    : undefined
  const retryButton = rejectedSendRetryButton(orcaStopView, messageId, t)
  const failureNotice = nativeChatFailureNotice({
    text: block.text,
    failure,
    agentName,
    hostAgentName,
    view: inGroupRoom ? 'group' : inSubagentSheet ? undefined : 'chat',
    hostLabel,
    remoteHost,
    wslDistro,
    unsentMessage,
    retry: retryButton !== undefined,
    t
  })
  const text = stopWords ? stopWords.title : (hostCopyStatusRowText(block, t) ?? failureNotice.text)
  const failureDetail = restartFailure
    ? agentSessionRestartFailureDetails(
        readWholeAgentSessionFailureFact(restartFailure),
        { agentName, hostName: structuredAgentSessionHostPlace(remoteHost, hostLabel, t) },
        sayAgentSessionFailureTranslated,
        sayAgentSessionStartNoticeTranslated
      )
    : failureNotice.details
  // The dock's card says the chat's current stop, and a past one leaves only Antigravity's sign-in
  // offer; a current notice the card is not saying (e.g. a /compact's) keeps its full row.
  // Mixed-block system messages and subagent sheets (no dock card) keep their full text and details.
  if (
    suppressUsageLimitRow &&
    !inSubagentSheet &&
    block.orcaStop === undefined &&
    failure?.kind === 'usageLimitReached' &&
    block.usageLimitTurnItemId !== nativeChatTranscriptUsageLimitTurnItemId(orcaStopView)
  ) {
    return <NativeChatPastLimitNotice block={block} agentName={agentName} />
  }
  const detail = failureDetail?.trim() !== text.trim() ? failureDetail : undefined
  const shownDetail = detail && nativeChatHostDetailText(detail, t)
  const tone = stopWords
    ? restartFailure
      ? 'error'
      : 'notice'
    : look.kind === 'line'
      ? look.tone
      : null
  if (tone === 'notice' && block.text === AGENT_SESSION_RESTART_CONTINUATION_NOTE) {
    return (
      // The clear border keeps its icon and words in the boxed notice's columns.
      <div className="flex items-start gap-2.5 border border-transparent px-3.5 py-1 text-sm text-chat-foreground-faint">
        <Play aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        <p className="min-w-0 flex-1 select-text [overflow-wrap:anywhere]">{text}</p>
      </div>
    )
  }
  const details =
    block.providerFrame || detail ? (
      <Details.ProviderFrameRow
        block={block}
        detail={shownDetail}
        summary={t('components.native-chat.notices.details', 'Details')}
        revealChevronOnHover
      />
    ) : null
  // A usage-limit notice copies its error through the transcript's Copy message.
  const copyId =
    failure?.kind === 'usageLimitReached' && orcaStop === undefined ? messageId : undefined
  const continueButton = continueOffered ? (
    <NativeChatInterruptedContinueButton size="toolbar" onContinue={orcaStopView.continueNow} />
  ) : null
  const setupButton = (
    <NativeChatSetupButton failureKind={block.failure?.kind} rowId={messageId} compact />
  )
  const plainRow = (
    <div
      data-native-chat-message-id={copyId}
      className={cn('space-y-2 text-sm text-chat-foreground', tone && toneClass('notice'))}
    >
      <div className="flex items-start gap-2">
        <p className="min-w-0 flex-1 whitespace-pre-wrap break-words">{text}</p>
        {continueButton}
      </div>
      {setupButton}
      {details}
    </div>
  )
  const row = (resolved: boolean): React.JSX.Element =>
    resolved ? (
      plainRow
    ) : (
      <NativeChatProblemNotice
        block={block}
        agentName={agentName}
        tone={tone}
        words={stopWords ?? text}
        detail={shownDetail}
        action={
          isNativeChatSetupFailureKind(block.failure?.kind) || continueButton ? (
            <>
              {setupButton}
              {continueButton}
            </>
          ) : (
            retryButton
          )
        }
        messageId={copyId}
        plain={plainRow}
      />
    )
  if (!orcaStop && failure?.kind === 'notSignedIn') {
    // The fact names the failure, so an older host's longer sentence still reads as the short one;
    // words beyond the standard sentence stay under Details.
    const hostWords = nativeChatSignInHostWords(block.text, failure, agentName)
    const rawDetail = detail?.trim()
    const signInDetail =
      hostWords && rawDetail
        ? hostWords.includes(rawDetail)
          ? hostWords.split(rawDetail).join(nativeChatHostDetailText(rawDetail, t))
          : `${hostWords}\n\n${shownDetail}`
        : (hostWords ?? shownDetail)
    return (
      <NativeChatTranscriptSignInNotice
        agentName={agentName}
        account={failure.account}
        rowId={messageId}
        fallback={row}
        details={Details.nativeChatProviderDetails(block, signInDetail, t)}
      />
    )
  }
  // Only setup failures read the setup context, so other rows skip its changes.
  return isNativeChatSetupFailureKind(block.failure?.kind) ? (
    <NativeChatSetupFailureRow rowId={messageId} row={row} />
  ) : (
    row(false)
  )
}

/** A setup failure a later successful turn resolved reads as history: muted, with no action. */
function NativeChatSetupFailureRow({
  rowId,
  row
}: {
  rowId: string | undefined
  row: (resolved: boolean) => React.JSX.Element
}): React.JSX.Element {
  return row(isNativeChatFailureRowResolved(useNativeChatHostSetupView(), rowId))
}
