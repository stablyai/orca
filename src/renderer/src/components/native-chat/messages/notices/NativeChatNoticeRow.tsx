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
import { NativeChatBotOfflineSkillsRow } from './NativeChatBotOfflineSkillsRow'
import { AlertCircle, AlertTriangle, Globe, Info, Notebook } from 'lucide-react'
import { NativeChatForkedFromRow } from './NativeChatForkedFromRow'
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
import { useNativeChatOrcaStopView } from './native-chat-orca-stop-context'
import { nativeChatTranscriptUsageLimitTurnItemId } from '../../usage/native-chat-usage-limit-dock-state'
import { NativeChatInterruptedContinueButton } from '../../usage/NativeChatInterruptedContinue'
import { nativeChatOrcaStopRowText } from '../../../../../../shared/native-chat/transcript/continuation/native-chat-orca-stop-words'
import { sayNativeChatOrcaStopTranslated } from './native-chat-orca-stop-words-text'
import { openBotSettings } from '@/lib/bots/settings/bot-settings-open'
import {
  BOT_CONTEXT_NOTE_COPY,
  type BotContextChange
} from '../../../../../../shared/bots/turns/bot-context-note'
import { NativeChatDividerRow } from '../../NativeChatDividerRow'
import { NativeChatCompactionNotice } from './NativeChatCompactionNotice'
import { NativeChatHostStatusLine } from './NativeChatHostStatusLine'
import * as Details from '../diagnostics/NativeChatProviderDetails'
import { NativeChatSetupButton } from '../../host-access/NativeChatSetupButton'
import {
  isNativeChatFailureRowResolved,
  isNativeChatSetupFailureKind,
  useNativeChatHostSetupView
} from '../../host-access/native-chat-host-setup'
import { agentSessionFailureDetailText } from '../../../../../../shared/agent-session/failures/agent-session-failure-quoted-detail'
import { readWholeAgentSessionFailureFact } from '../../../../../../shared/agent-session/failures/agent-session-failure'
import { nativeChatFailureNoticeText } from './native-chat-failure-notice-text'
import { nativeChatHostDetailText } from './native-chat-host-detail-text'
import { NativeChatTranscriptSignInNotice } from '../../host-access/NativeChatSignInRow'
import { nativeChatSignInHostWords } from '../../host-access/native-chat-sign-in-notice'
import { NativeChatNoticeAuthRecovery } from '../../antigravity-auth/NativeChatAntigravityAuthRecovery'
import { NATIVE_CHAT_GOAL_CHECK_SUMMARY } from '../../../../../../shared/native-chat/transcript/turns/native-chat-thread-goal-rows'
import { CODEX_BROWSER_COMPLETION_PRESENTATION } from '../../../../../../shared/agent-session/journal/codex-browser-completion'

const FOREIGN_ORG_THINKING_TITLE = "Claude can't use thinking from another organization"
// Only this exact address links; every other string in the note stays plain text.
const FOREIGN_ORG_THINKING_DOCS =
  /(?<!\S)https:\/\/platform\.claude\.com\/docs\/en\/build-with-claude\/preserved-thinking(?=[.,;:)]*(?:\s|$))/g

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

function foreignOrgThinkingRow(
  text: string,
  timestamp: number | null,
  messageId?: string
): React.JSX.Element {
  const detail: React.ReactNode[] = []
  let end = FOREIGN_ORG_THINKING_TITLE.length + 1
  for (const match of text.matchAll(FOREIGN_ORG_THINKING_DOCS)) {
    const url = match[0]
    detail.push(
      text.slice(end, match.index),
      <a
        key={match.index}
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        className="underline underline-offset-2"
      >
        {url}
      </a>
    )
    end = match.index + url.length
  }
  detail.push(text.slice(end))
  return (
    <NativeChatEventRow
      icon={<AlertTriangle aria-hidden className="size-3.5 text-chat-warning" />}
      label={FOREIGN_ORG_THINKING_TITLE}
      timestamp={timestamp}
      disclosureKey={messageId ? `foreign-org-thinking:${messageId}` : undefined}
      clampDetails={false}
      chevronInline
      chevronAtRest
      details={<p className="whitespace-pre-wrap">{detail}</p>}
    >
      <span className="text-chat-warning">{FOREIGN_ORG_THINKING_TITLE}</span>
    </NativeChatEventRow>
  )
}

export function NativeChatNoticeRow({
  block,
  messageId,
  timestamp = null,
  agentName,
  hostAgentName,
  suppressUsageLimitRow = true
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
}): React.JSX.Element {
  const t = useTranslate()
  const inSubagentSheet = useContext(NativeChatInSubagentSheet)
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
  if (
    look.kind === 'line' &&
    look.tone === 'warning' &&
    block.text.startsWith(`${FOREIGN_ORG_THINKING_TITLE}\n`)
  ) {
    return foreignOrgThinkingRow(block.text, timestamp, messageId)
  }
  // Name Orca and its host as the stop cause; without host context, preserve the original words.
  const { orcaStop } = block
  const { hostLabel, remoteHost, continueAvailable, wslDistro } = orcaStopView
  // A paired server with no name to show is still a remote server; its id is not a name.
  const machine =
    hostLabel ?? (remoteHost ? sayNativeChatOrcaStopTranslated('unnamedServer') : null)
  const named = orcaStop !== undefined && machine !== null
  const continueOffered =
    orcaStop?.turnItemId !== undefined && orcaStop.turnItemId === orcaStopView.offeredTurnItemId
  const failure = readWholeAgentSessionFailureFact(block.failure)
  const text = named
    ? nativeChatOrcaStopRowText(
        orcaStop.cause,
        machine,
        { continueAvailable, remoteHost },
        sayNativeChatOrcaStopTranslated
      )
    : (hostCopyStatusRowText(block, t) ??
      nativeChatFailureNoticeText({
        text: block.text,
        failure,
        agentName,
        hostAgentName,
        hostLabel,
        remoteHost,
        wslDistro,
        t
      }))
  const failureDetail = agentSessionFailureDetailText(failure)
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
    return <NativeChatNoticeAuthRecovery block={block} agentName={agentName} standalone />
  }
  const detail = failureDetail?.trim() !== text.trim() ? failureDetail : undefined
  const shownDetail = detail && nativeChatHostDetailText(detail, t)
  const tone = named ? 'notice' : look.kind === 'line' ? look.tone : null
  const Icon =
    tone === 'warning'
      ? AlertTriangle
      : tone === 'error'
        ? AlertCircle
        : tone === 'notice'
          ? Info
          : null
  const details =
    block.providerFrame || detail ? (
      <Details.ProviderFrameRow
        block={block}
        detail={shownDetail}
        summary={t('components.native-chat.notices.details', 'Details')}
        revealChevronOnHover
      />
    ) : null
  const row = (resolved: boolean): React.JSX.Element => (
    <div
      // A usage-limit notice copies its error through the transcript's Copy message.
      data-native-chat-message-id={
        failure?.kind === 'usageLimitReached' && orcaStop === undefined ? messageId : undefined
      }
      className={cn(
        'space-y-2 text-sm text-chat-foreground',
        Icon && !resolved && 'rounded-md border border-border bg-muted/20 p-3',
        tone && toneClass(resolved ? 'notice' : tone)
      )}
    >
      <div className="flex items-start gap-2">
        {Icon ? <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0" /> : null}
        <p className="min-w-0 flex-1 whitespace-pre-wrap break-words">{text}</p>
        {continueOffered ? (
          <NativeChatInterruptedContinueButton onContinue={orcaStopView.continueNow} />
        ) : null}
      </div>
      <NativeChatSetupButton failureKind={block.failure?.kind} rowId={messageId} />
      {resolved ? null : <NativeChatNoticeAuthRecovery block={block} agentName={agentName} />}
      {details}
    </div>
  )
  if (!named && failure?.kind === 'notSignedIn') {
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
        details={
          block.providerFrame || signInDetail ? (
            <Details.ProviderFrameRow
              block={block}
              detail={signInDetail}
              summary={t('components.native-chat.notices.details', 'Details')}
              revealChevronOnHover
            />
          ) : null
        }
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
