import {
  NativeChatHeldTextSessionContext,
  NativeChatReplyRevealsContext,
  NativeChatSaveFallbackContext,
  useNativeChatHeldReveals
} from '../../markdown/native-chat-reply-reveals'
import type { NativeChatTranscriptRowContext } from '../rows/NativeChatTranscriptRow'
import { NativeChatModSite } from '../../mod-panes/NativeChatModSite'
import { useId, useMemo } from 'react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type {
  AgentSessionTurnRetryActivity,
  AgentSessionTurnRetryReason
} from '../../../../../../shared/agent-session/agent-session-wire'
import type { NativeChatLiveLine } from '../../../../../../shared/native-chat/transcript/row-content/native-chat-live-line'
import { nativeChatReasoningDisclosureKey } from '../../../../../../shared/native-chat/transcript/row-content/native-chat-reasoning-row'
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
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useRetryCountdownSeconds } from './use-retry-countdown-seconds'

// Literal keys with literal fallbacks: a dynamic key registers no catalog reference.
function statusLabel(
  key: Extract<NativeChatActiveTurnLabel, { source: 'status' }>['key'],
  t: Translate = translate
): string {
  switch (key) {
    case 'thinking':
      return t('components.native-chat.status.thinking', 'Thinking')
    case 'stopping':
      return t('components.native-chat.status.stopping', 'Stopping…')
    case 'working':
      return t('components.native-chat.status.working', 'Working…')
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

/** The line's words as a mod rewrote them; null when none did. `rewritten` holds only what changed. */
function modSpinnerLabel(
  rewritten: Record<string, unknown> | null,
  own: { word: string; message: null; suffix: string } | null
): string | null {
  if (
    rewritten === null ||
    own === null ||
    !['word', 'message', 'suffix'].some((name) => name in rewritten)
  ) {
    return null
  }
  const props: Record<string, unknown> = { ...own, ...rewritten }
  const words = typeof props.message === 'string' ? props.message : props.word
  return typeof words === 'string'
    ? `${words}${typeof props.suffix === 'string' ? props.suffix : ''}`
    : null
}

/** Keep the clock in the turn bar; this tail shows activity or discloses open reasoning. */
export function NativeChatTurnActivityLine({
  line,
  context
}: {
  line: NativeChatLiveLine
  /** The transcript's, so reasoning held while the window was hidden is drawn at once too. */
  context?: Pick<NativeChatTranscriptRowContext, 'heldTextSession' | 'savesAsRepliesGrow'>
}): React.JSX.Element {
  const t = useTranslate()
  const resolved = describeNativeChatActiveTurnLabel(line)
  const retryAt = resolved.source === 'retry' ? resolved.retry.retryAt : undefined
  const remainingSeconds = useRetryCountdownSeconds(retryAt)
  const retryTooltip =
    resolved.source === 'retry'
      ? ((resolved.retry.reason ? retryReasonLabel(resolved.retry.reason, t) : undefined) ??
        resolved.retry.rawMessage)
      : undefined
  const ownLabel =
    resolved.source === 'retry'
      ? retryStatusLabel(resolved.retry, remainingSeconds, t)
      : resolved.source === 'activity'
        ? resolved.text
        : resolved.source === 'waiting'
          ? resolved.delivering
            ? t('components.native-chat.status.sendingTo', 'Sending to {{agent}}…', {
                agent: resolved.agentName
              })
            : t('components.native-chat.status.waitingFor', 'Waiting for {{agent}}…', {
                agent: resolved.agentName
              })
          : resolved.source === 'compacting'
            ? t('components.native-chat.status.compacting', 'Compacting context…')
            : statusLabel(resolved.key, t)
  // Only what the turn is doing is a mod's to reword: never a retry, a stop or a wait.
  const word =
    resolved.source === 'activity' || (resolved.source === 'status' && resolved.key !== 'stopping')
      ? ownLabel.replace(/(?:…|\.{3})$/, '')
      : null
  const mode = line.thinking
    ? 'thinking'
    : resolved.source === 'activity'
      ? 'tool-use'
      : 'responding'
  const modProps = useMemo(
    () => (word === null ? null : { word, message: null, suffix: '…', mode }),
    [mode, word]
  )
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
        <NativeChatCompactionRow state="running" label={ownLabel} />
      </div>
    )
  }
  const labelClassName =
    resolved.source === 'retry'
      ? 'min-w-0 truncate tabular-nums text-chat-foreground'
      : 'min-w-0 truncate text-chat-foreground'
  const draw = (label: string): React.JSX.Element => (
    <Collapsible data-native-chat-activity-line="" open={open} onOpenChange={disclosure.setOpen}>
      {/* Keep one live region so label changes announce; overlay its trigger and place reasoning outside it. */}
      <div
        className="group/timeline-row relative flex min-h-6 items-center gap-1.5 text-sm leading-relaxed text-chat-foreground-faint"
        data-native-chat-turn-activity="true"
        data-state={open ? 'open' : 'closed'}
        aria-live="polite"
        aria-atomic="true"
      >
        {retryTooltip ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <span
                tabIndex={0}
                className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <LoadingSpinner className="size-4 shrink-0" />
                <span id={labelId} className={labelClassName}>
                  {label}
                </span>
              </span>
            </TooltipTrigger>
            <TooltipContent side="right" sideOffset={8} className="max-w-sm break-words">
              {retryTooltip}
            </TooltipContent>
          </Tooltip>
        ) : (
          <>
            <LoadingSpinner className="size-4 shrink-0" />
            <span id={labelId} className={labelClassName}>
              {label}
            </span>
          </>
        )}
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
                  markdown={reasoning.markdown}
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
  return (
    <NativeChatModSite component="Spinner" instanceId="spinner" props={modProps}>
      {(props) => draw(modSpinnerLabel(props, modProps) ?? ownLabel)}
    </NativeChatModSite>
  )
}
