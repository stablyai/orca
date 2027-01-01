import {
  NativeChatHeldTextSessionContext,
  NativeChatReplyRevealsContext,
  NativeChatSaveFallbackContext,
  useNativeChatHeldReveals
} from '../../markdown/native-chat-reply-reveals'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import type { NativeChatTranscriptRowContext } from '../rows/NativeChatTranscriptRow'
import { isNativeChatThoughtHeadline } from '#shared/native-chat/tools/native-chat-live-step'
import { Clock } from 'lucide-react'
import { useContext, useId } from 'react'
import { cn } from '@/lib/class-names'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type {
  AgentSessionTurnRetryActivity,
  AgentSessionTurnRetryReason
} from '../../../../../../shared/agent-session/agent-session-wire'
import type { NativeChatLiveLine } from '../../../../../../shared/native-chat/transcript/row-content/native-chat-live-line'
import {
  nativeChatReasoningDisclosureKey,
  type NativeChatLiveReasoning
} from '../../../../../../shared/native-chat/transcript/row-content/native-chat-reasoning-row'
import { NativeChatCompactionRow } from '../notices/NativeChatCompactionRow'
import { describeNativeChatRetryStatus } from '../../../../../../shared/native-chat/transcript/turns/native-chat-retry-status'
import {
  describeNativeChatActiveTurnLabel,
  formatNativeChatDuration,
  type NativeChatActiveTurnLabel
} from '../../../../../../shared/native-chat/transcript/turns/native-chat-turn-status'
import { NativeChatReasoningBody } from './NativeChatReasoningDisclosure'
import { NativeChatTimelineRightSlot } from '../events/native-chat-timeline-row'
import { useNativeChatDisclosure } from '../disclosure/native-chat-disclosure-store'
import {
  NativeChatLiveSweep,
  NativeChatPauseInRunContext,
  NativeChatTextsAppearingContext,
  NativeChatThinkingLabel
} from '../../conversation/turns/NativeChatLiveClock'
import { NativeChatToolRunIcon } from '../../tools/lines/NativeChatToolIcon'
import { backgroundWaitStatusLabel } from './native-chat-background-wait-label'
import { useRetryCountdownSeconds } from './use-retry-countdown-seconds'

// Literal keys with literal fallbacks: a dynamic key registers no catalog reference.
function statusLabel(
  key: Extract<NativeChatActiveTurnLabel, { source: 'status' }>['key'],
  t: Translate = translate
): string {
  switch (key) {
    // The generic line shows only while the turn is quiet, which reads as thinking.
    case 'thinking':
    case 'working':
      return t('components.native-chat.status.thinking', 'Thinking')
    case 'stopping':
      return t('components.native-chat.status.stopping', 'Stopping…')
  }
}

function retryReasonLabel(
  reason: AgentSessionTurnRetryReason,
  t: Translate = translate
): string | undefined {
  switch (reason) {
    case 'stream_idle_timeout':
      return t('components.native-chat.status.retryReasonStreamIdleTimeout', 'Stream idle timeout')
    case 'request_timed_out':
      return t('components.native-chat.status.retryReasonRequestTimedOut', 'Request timed out')
    case 'connection_refused':
      return t('components.native-chat.status.retryReasonConnectionRefused', 'Connection refused')
    case 'connection_closed':
      return t('components.native-chat.status.retryReasonConnectionClosed', 'Connection closed')
    case 'network_error':
      return t('components.native-chat.status.retryReasonNetworkError', 'Network error')
  }
}

function retryStatusLabel(
  retry: AgentSessionTurnRetryActivity,
  remainingSeconds: number,
  t: Translate = translate
): string {
  const label = localizedRetryStatus(retry, remainingSeconds, t)
  return typeof retry.attempt === 'number' && retry.attempt > 0 && retry.maxAttempts === undefined
    ? t('components.native-chat.status.retryWithAttemptNumber', '{{label}} (#{{attempt}})', {
        label,
        attempt: retry.attempt
      })
    : label
}

function localizedRetryStatus(
  retry: AgentSessionTurnRetryActivity,
  remainingSeconds: number,
  t: Translate
): string {
  const { key, params } = describeNativeChatRetryStatus(retry, remainingSeconds, (seconds) =>
    formatNativeChatDuration(seconds, t)
  )
  switch (key) {
    case 'rateLimitedRetryingInAttempts':
      return t(
        'components.native-chat.status.rateLimitedRetryingInAttempts',
        'Rate limited · retrying in {{duration}} ({{attempt}}/{{maxAttempts}})',
        params
      )
    case 'rateLimitedRetryingIn':
      return t(
        'components.native-chat.status.rateLimitedRetryingIn',
        'Rate limited · retrying in {{duration}}',
        params
      )
    case 'rateLimitedRetryingAttempts':
      return t(
        'components.native-chat.status.rateLimitedRetryingAttempts',
        'Rate limited · retrying ({{attempt}}/{{maxAttempts}})',
        params
      )
    case 'rateLimitedRetrying':
      return t('components.native-chat.status.rateLimitedRetrying', 'Rate limited · retrying')
    case 'serverBusyRetryingInAttempts':
      return t(
        'components.native-chat.status.serverBusyRetryingInAttempts',
        'Server busy · retrying in {{duration}} ({{attempt}}/{{maxAttempts}})',
        params
      )
    case 'serverBusyRetryingIn':
      return t(
        'components.native-chat.status.serverBusyRetryingIn',
        'Server busy · retrying in {{duration}}',
        params
      )
    case 'serverBusyRetryingAttempts':
      return t(
        'components.native-chat.status.serverBusyRetryingAttempts',
        'Server busy · retrying ({{attempt}}/{{maxAttempts}})',
        params
      )
    case 'serverBusyRetrying':
      return t('components.native-chat.status.serverBusyRetrying', 'Server busy · retrying')
    case 'connectionProblemRetryingInAttempts':
      return t(
        'components.native-chat.status.connectionProblemRetryingInAttempts',
        'Connection problem · retrying in {{duration}} ({{attempt}}/{{maxAttempts}})',
        params
      )
    case 'connectionProblemRetryingIn':
      return t(
        'components.native-chat.status.connectionProblemRetryingIn',
        'Connection problem · retrying in {{duration}}',
        params
      )
    case 'connectionProblemRetryingAttempts':
      return t(
        'components.native-chat.status.connectionProblemRetryingAttempts',
        'Connection problem · retrying ({{attempt}}/{{maxAttempts}})',
        params
      )
    case 'connectionProblemRetrying':
      return t(
        'components.native-chat.status.connectionProblemRetrying',
        'Connection problem · retrying'
      )
    case 'temporaryErrorRetryingInAttempts':
      return t(
        'components.native-chat.status.temporaryErrorRetryingInAttempts',
        'Temporary error · retrying in {{duration}} ({{attempt}}/{{maxAttempts}})',
        params
      )
    case 'temporaryErrorRetryingIn':
      return t(
        'components.native-chat.status.temporaryErrorRetryingIn',
        'Temporary error · retrying in {{duration}}',
        params
      )
    case 'temporaryErrorRetryingAttempts':
      return t(
        'components.native-chat.status.temporaryErrorRetryingAttempts',
        'Temporary error · retrying ({{attempt}}/{{maxAttempts}})',
        params
      )
    case 'temporaryErrorRetrying':
      return t('components.native-chat.status.temporaryErrorRetrying', 'Temporary error · retrying')
    case 'temporaryErrorWithHttpStatusRetryingInAttempts':
      return t(
        'components.native-chat.status.temporaryErrorWithHttpStatusRetryingInAttempts',
        'Temporary error · retrying in {{duration}} ({{attempt}}/{{maxAttempts}}) (HTTP {{httpStatus}})',
        params
      )
    case 'temporaryErrorWithHttpStatusRetryingIn':
      return t(
        'components.native-chat.status.temporaryErrorWithHttpStatusRetryingIn',
        'Temporary error · retrying in {{duration}} (HTTP {{httpStatus}})',
        params
      )
    case 'temporaryErrorWithHttpStatusRetryingAttempts':
      return t(
        'components.native-chat.status.temporaryErrorWithHttpStatusRetryingAttempts',
        'Temporary error · retrying ({{attempt}}/{{maxAttempts}}) (HTTP {{httpStatus}})',
        params
      )
    case 'temporaryErrorWithHttpStatusRetrying':
      return t(
        'components.native-chat.status.temporaryErrorWithHttpStatusRetrying',
        'Temporary error · retrying (HTTP {{httpStatus}})',
        params
      )
  }
}

function activityLabel(
  resolved: NativeChatActiveTurnLabel,
  remainingSeconds: number,
  t: Translate
): string {
  switch (resolved.source) {
    case 'retry':
      return retryStatusLabel(resolved.retry, remainingSeconds, t)
    case 'backgroundWait':
      return backgroundWaitStatusLabel(resolved.backgroundWait, t)
    case 'activity':
      return resolved.text
    case 'waiting':
      return resolved.delivering
        ? t('components.native-chat.status.sendingTo', 'Sending to {{agent}}…', {
            agent: resolved.agentName
          })
        : t('components.native-chat.status.waitingFor', 'Waiting for {{agent}}…', {
            agent: resolved.agentName
          })
    case 'compacting':
      return t('components.native-chat.status.compacting', 'Compacting context…')
    case 'status':
      return statusLabel(resolved.key, t)
  }
}

/** Why the turn is retrying: a known reason in our words, else the provider's own. */
function retryCause(
  { reason, rawMessage }: AgentSessionTurnRetryActivity,
  t: Translate
): string | undefined {
  return (reason ? retryReasonLabel(reason, t) : undefined) ?? rawMessage
}

const pauseWords = ({ earlier = [], markdown }: NativeChatLiveReasoning): string =>
  [...earlier, markdown].join('\n\n')

const LINE_BOX = 'min-h-6 text-sm leading-relaxed'
const THINKING_BOX = 'py-0.5'
const joinsRowAbove = (above: NativeChatTranscriptSlot | undefined): boolean =>
  above?.kind === 'message' && (above.status !== undefined || above.message.role !== 'user')

/** Keeps the page from shortening, which drops every row, when text or a call takes the line's place. */
export function NativeChatLiveLineSpace({
  above,
  thinking = true
}: {
  above?: NativeChatTranscriptSlot
  /** Whether the line it stands for is a thinking one, whose box differs. */
  thinking?: boolean
}): React.JSX.Element {
  return (
    <div
      aria-hidden
      data-native-chat-find-skip
      className={cn(
        'select-none',
        LINE_BOX,
        thinking && THINKING_BOX,
        thinking && joinsRowAbove(above) && '-mt-2'
      )}
    >
      {'\u00a0'}
    </div>
  )
}

/** Keep the clock in the turn bar; this tail shows activity or discloses open reasoning. */
export function NativeChatTurnActivityLine({
  line,
  context,
  above
}: {
  line: NativeChatLiveLine
  /** The transcript's, so reasoning held while the window was hidden is drawn at once too. */
  context?: Pick<NativeChatTranscriptRowContext, 'heldTextSession' | 'savesAsRepliesGrow'>
  /** Thinking sits the small gap below its own turn's rows, the full one below a person's message. */
  above?: NativeChatTranscriptSlot
}): React.JSX.Element {
  const t = useTranslate()
  const textsAppearing = useContext(NativeChatTextsAppearingContext)
  const pauseInRun = useContext(NativeChatPauseInRunContext)
  const resolved = describeNativeChatActiveTurnLabel(line)
  const retryAt = resolved.source === 'retry' ? resolved.retry.retryAt : undefined
  const remainingSeconds = useRetryCountdownSeconds(retryAt)
  const retryTooltip = resolved.source === 'retry' ? retryCause(resolved.retry, t) : undefined
  const label = activityLabel(resolved, remainingSeconds, t)
  const { reasoning } = line
  // The finished row reads this key too, so a block opened here lands open once it ends.
  const disclosureKey = reasoning
    ? nativeChatReasoningDisclosureKey(reasoning.message.id)
    : undefined
  const disclosure = useNativeChatDisclosure(disclosureKey, false)
  const open = reasoning !== null && disclosure.open
  const labelId = useId()
  // The body unmounts when collapsed; this line outlives it, so its reveal resumes on reopening.
  const heldReveals = useNativeChatHeldReveals(disclosureKey)

  if (resolved.source === 'compacting') {
    return (
      <div aria-live="polite" aria-atomic="true" data-native-chat-turn-activity="true">
        <NativeChatCompactionRow state="running" label={label} />
      </div>
    )
  }
  const isBackgroundWait = resolved.source === 'backgroundWait'
  const headline =
    resolved.source === 'activity' && isNativeChatThoughtHeadline(line.thinking, resolved.text)
  const thinking = headline || (resolved.source === 'status' && resolved.key !== 'stopping')
  const joinsAbove = joinsRowAbove(above)
  const waits = line.waitingFor === null && (thinking || resolved.source === 'activity')
  // Nothing stands below text still appearing, except what stops or holds up the turn. An open
  // thought's own words count too, but they are the line's.
  const drawnInRun =
    thinking &&
    line.waitingFor === null &&
    (pauseInRun === 'collapsed' || (pauseInRun === 'opened' && reasoning === null))
  if (line.space || drawnInRun || (textsAppearing > 0 && waits && !open)) {
    return <NativeChatLiveLineSpace above={above} thinking={thinking} />
  }
  const clock = thinking ? (
    <NativeChatThinkingLabel
      startedAt={line.startedAt ?? null}
      endedAt={line.endedAt}
      thoughtId={line.reasoning?.rowIds?.at(-1)}
      headed={headline}
    />
  ) : null
  const labelNode = (
    <span id={labelId} className="relative min-w-0 truncate tabular-nums text-muted-foreground">
      {thinking && !headline ? (
        <>
          {/* Announced once: the visible words change every second. */}
          <span className="sr-only">{label}</span>
          {clock}
        </>
      ) : isBackgroundWait ? (
        label
      ) : (
        <>
          {label}
          <NativeChatLiveSweep words={label} />
        </>
      )}
    </span>
  )
  return (
    <Collapsible data-native-chat-activity-line="" open={open} onOpenChange={disclosure.setOpen}>
      {/* Keep one live region so label changes announce; overlay its trigger and place reasoning outside it. */}
      <div
        // In a narrow named bot's bar (`/turn`), as small as the clock it stands for.
        className={cn(
          'group/timeline-row relative flex items-center gap-1.5 text-chat-foreground-faint @max-[18em]/turn:min-h-0 @max-[18em]/turn:text-xs',
          LINE_BOX,
          // Stands where its finished "Thought for" row will.
          thinking && THINKING_BOX,
          thinking && joinsAbove && '-mt-2',
          thinking && 'duration-150 animate-in fade-in-0 motion-reduce:animate-none'
        )}
        data-native-chat-turn-activity="true"
        data-state={open ? 'open' : 'closed'}
        aria-live="polite"
        aria-atomic="true"
      >
        {thinking ? (
          <NativeChatToolRunIcon iconName="brain" className="text-chat-foreground-faint" />
        ) : isBackgroundWait ? (
          <Clock aria-hidden className="size-4 shrink-0 text-chat-foreground-faint" />
        ) : null}
        {retryTooltip ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <span
                tabIndex={0}
                className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {labelNode}
              </span>
            </TooltipTrigger>
            <TooltipContent side="right" sideOffset={8} className="max-w-sm break-words">
              {retryTooltip}
            </TooltipContent>
          </Tooltip>
        ) : (
          labelNode
        )}
        {headline ? clock : null}
        {reasoning ? (
          <>
            <NativeChatTimelineRightSlot kind="chevron" open={open} className="ms-0 size-3.5" />
            <CollapsibleTrigger asChild>
              <button
                type="button"
                aria-labelledby={labelId}
                className="absolute inset-0 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              />
            </CollapsibleTrigger>
          </>
        ) : null}
      </div>
      {reasoning ? (
        <CollapsibleContent>
          <NativeChatReplyRevealsContext.Provider value={heldReveals}>
            <NativeChatHeldTextSessionContext.Provider value={context?.heldTextSession}>
              <NativeChatSaveFallbackContext.Provider value={context?.savesAsRepliesGrow ?? false}>
                <NativeChatReasoningBody
                  rowKey={disclosureKey}
                  markdown={open ? pauseWords(reasoning) : ''}
                  streaming
                  growing
                  savedRevision={reasoning.message.journalRevision}
                />
              </NativeChatSaveFallbackContext.Provider>
            </NativeChatHeldTextSessionContext.Provider>
          </NativeChatReplyRevealsContext.Provider>
        </CollapsibleContent>
      ) : null}
    </Collapsible>
  )
}
