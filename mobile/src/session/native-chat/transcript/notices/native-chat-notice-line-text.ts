import {
  isTextBlock,
  type NativeChatBlock,
  type NativeChatTextBlock
} from '#shared/native-chat/native-chat-types'
import {
  readWholeAgentSessionFailureFact,
  type AgentSessionFailureFact
} from '#shared/agent-session/failures/agent-session-failure'
import type { AgentSessionFailureSay } from '#shared/agent-session/failures/agent-session-failure-copy'
import { commandUnavailableText } from '#shared/agent-session/failures/agent-session-command-refusal-words'
import { agentSessionFailureSentence } from '#shared/agent-session/failures/agent-session-failure-words'
import {
  agentSessionRestartFailureDetails,
  agentSessionStartNotice,
  recordedStartFailure
} from '#shared/agent-session/failures/agent-session-start-notice-words'
import { agentSessionFailureDetails } from '#shared/agent-session/failures/agent-session-start-problem-words'
import {
  isContinuedStop,
  joinedRestartFailure
} from '#shared/native-chat/transcript/continuation/native-chat-joined-restart-rows'
import { nativeChatOrcaStopRowText } from '#shared/native-chat/transcript/continuation/native-chat-orca-stop-words'
import { joinSentences, sentenceStop } from '#shared/text/sentence-joining'
import { botCodedText } from '#shared/bots/core/bot-failure-copy'
import { TIDY_UP_OFF_NOTE_COPY } from '#shared/bots/look-around/bot-look-around-off-note'
import type { MobileNativeChatNoticeView } from './mobile-native-chat-notice-context'
import { nativeChatOrcaStopSay } from './native-chat-orca-stop-copy'
import { nativeChatRestartNoteText } from './native-chat-restart-note-copy'
import { hostCopyStatusRowText } from '../../host-copy-text'
import { nativeChatUsageLimitText } from './native-chat-usage-limit-copy'
import { mobileAgentSessionFailureSay } from '../../agent-session/agent-session-failure-copy'
import { mobileAgentSessionStartNoticeSay } from '../../agent-session/agent-session-start-failure-copy'
import type { Translate } from '../../../../i18n/mobile-i18n'
import type { BotContextChange } from '#shared/bots/turns/bot-context-note'
import type { NativeChatNoticeLook } from '#shared/native-chat/transcript/notices/native-chat-notice'
import {
  harnessSwitchModelLabel,
  type AgentSessionChangeSurface
} from '#shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { mobileTuiAgentLabel } from '../../../../agents/mobile-tui-agents'

/** What a turn carried to a bot: its edited soul, its edited memory, or both, in one phrase. */
export function botContextWords(changed: readonly BotContextChange[], t: Translate): string {
  if (!changed.includes('memory')) {
    return t('chat.botContext.soulUpdated', 'Soul updated')
  }
  return changed.includes('soul')
    ? t('chat.botContext.bothUpdated', 'Soul and memory updated')
    : t('chat.botContext.memoryUpdated', 'Memory updated')
}

/** A system row with no notice block, e.g. a provider fallback row, read as one quiet line. */
export function quietNoticeText(blocks: readonly NativeChatBlock[], t: Translate): string {
  return blocks
    .filter(isTextBlock)
    .map((block) => hostCopyStatusRowText(block, t) ?? block.text)
    .join('\n')
}

/** A notice's words and its Details: the short card for a failed start, else the line and the failure's own detail. */
export function noticeWords(
  notice: NativeChatTextBlock,
  names: MobileNativeChatNoticeView,
  unsentMessage: 'said' | 'unsaid' | undefined,
  t: Translate,
  /** The row has a Retry button. */
  retry = false
): { text: string; details?: string; startCard?: boolean } {
  const restartFailure = notice.orcaStop ? joinedRestartFailure(notice) : undefined
  if (restartFailure) {
    const say = mobileAgentSessionFailureSay(t)
    const hostName = names.hostName ?? nativeChatOrcaStopSay(t)('unnamedServer')
    return {
      text: noticeLineText(notice, names, t, undefined),
      details: agentSessionRestartFailureDetails(
        readWholeAgentSessionFailureFact(restartFailure),
        { agentName: names.agentName, hostName },
        say,
        mobileAgentSessionStartNoticeSay(t)
      ),
      startCard: true
    }
  }
  const failure = notice.failure ? readWholeAgentSessionFailureFact(notice.failure) : undefined
  if (!failure) {
    return { text: noticeLineText(notice, names, t, undefined) }
  }
  const { agentName } = names
  const say = mobileAgentSessionFailureSay(t)
  const recorded = recordedStartFailure(notice.text, failure, [agentName])
  const start =
    recorded &&
    agentSessionStartNotice(
      failure,
      {
        agentName,
        hostName: names.hostName ?? nativeChatOrcaStopSay(t)('unnamedServer'),
        unsentMessage,
        command: recorded.command,
        retry
      },
      say,
      mobileAgentSessionStartNoticeSay(t)
    )
  return start
    ? { ...start, startCard: true }
    : {
        text: noticeLineText(notice, names, t, failure, say),
        details: agentSessionFailureDetails(failure, say)
      }
}

// The phone always reads its Orca host as remote.
function noticeLineText(
  notice: NativeChatTextBlock,
  names: MobileNativeChatNoticeView,
  t: Translate,
  failure: AgentSessionFailureFact | undefined,
  say?: AgentSessionFailureSay
): string {
  if (notice.botContext) {
    return botContextWords(notice.botContext.changed, t)
  }
  if (notice.tidyUp) {
    const changes = t('chat.tidyUp.changes', '{{count}} changes', {
      count: notice.tidyUp.changes,
      defaultValue_one: '{{count}} change'
    })
    return `${t('chat.tidyUp.tidiedMemory', 'Tidied memory')} · ${changes}`
  }
  if (notice.orcaStop) {
    const stopSay = nativeChatOrcaStopSay(t)
    const { cause } = notice.orcaStop
    const continueAvailable = names.continuation?.continueAvailable === true
    if (joinedRestartFailure(notice) && (cause === 'quit' || cause === 'crash')) {
      const title = t('chat.orcaStop.titleInterrupted', 'Response interrupted')
      const machine = names.hostName ?? stopSay('unnamedServer')
      const detail =
        cause === 'crash'
          ? t('chat.orcaStop.detailRestarted', 'The app restarted on {{machine}}.', { machine })
          : names.hostName
            ? t('chat.orcaStop.detailClosed', 'The app was closed on {{machine}}.', { machine })
            : t('chat.orcaStop.detailStopped', 'The app stopped on {{machine}}.', { machine })
      return joinSentences([
        `${title}${sentenceStop(title)}`,
        detail,
        ...(continueAvailable ? [] : [stopSay('canContinue')])
      ])
    }
    const continued = isContinuedStop(notice)
    const stopped = nativeChatOrcaStopRowText(
      cause,
      names.hostName ?? stopSay('unnamedServer'),
      { continueAvailable: continued || continueAvailable, remoteHost: true },
      stopSay
    )
    return continued
      ? joinSentences([
          stopped,
          t('chat.restartNote.continued', 'The agent was asked to continue after the restart.')
        ])
      : stopped
  }
  if (notice.lookAroundOff) {
    return t(
      'chat.lookAroundOff.turnedOff',
      'Look around turned off: the last {{count}} looks failed. Turn it back on in Settings.',
      {
        count: notice.lookAroundOff.count,
        defaultValue_one:
          'Look around turned off: the last {{count}} look failed. Turn it back on in Settings.'
      }
    )
  }
  if (notice.tidyUpOff) {
    const { count, error, failure: tidyFailure } = notice.tidyUpOff
    return t('chat.tidyUpOff.turnedOff', TIDY_UP_OFF_NOTE_COPY.turnedOffOther, {
      count,
      error: botCodedText(error, tidyFailure, t),
      defaultValue_one: TIDY_UP_OFF_NOTE_COPY.turnedOffOne
    })
  }
  if (failure?.kind === 'usageLimitReached') {
    return nativeChatUsageLimitText(failure.usageLimit, names.agentName, t)
  }
  if (failure?.kind === 'commandUnavailable') {
    return commandUnavailableText(notice.text, say ?? mobileAgentSessionFailureSay(t))
  }
  // Only reword text fully described by its fact; other host text stays as written.
  const context = { agentName: names.agentName }
  const surface =
    failure &&
    (failure.wslOffline !== undefined ||
      failure.startProblem !== undefined ||
      [
        'antigravityAuthUnreachable',
        'savedConversationMissing',
        'autoPermissionUnavailable',
        'claudeBackgroundSessionOwned',
        'pluginInputRequired',
        'modelUnavailable',
        'providerUnavailable',
        'providerSafetyStopped',
        'providerResponseFailed',
        'permissionCheckUnavailable',
        'hostDiskFull',
        'contextFull',
        'compactionFailed',
        'compactionUnconfirmed',
        'sessionRestoredWithHistory',
        'sessionReplacedForMcpServers'
      ].includes(failure.kind))
      ? (['row', 'rejection'] as const).find((candidate) =>
          // Some hosts record these words without the agent's name.
          [context, {}].some(
            (named) => notice.text === agentSessionFailureSentence(failure, candidate, named)
          )
        )
      : undefined
  return failure && surface
    ? agentSessionFailureSentence(
        failure,
        surface,
        { ...context, view: names.view },
        say ?? mobileAgentSessionFailureSay(t)
      )
    : (nativeChatRestartNoteText(notice.text, t) ?? hostCopyStatusRowText(notice, t) ?? notice.text)
}

function changedWords(t: Translate, via: AgentSessionChangeSurface | undefined, when: string) {
  if (via === 'cli') {
    return t('chat.notice.changedFromCli', 'Changed from the command line · {{when}}', { when })
  }
  if (via === 'composer') {
    return t('chat.notice.changedInChat', 'Changed in this chat · {{when}}', { when })
  }
  return t('chat.notice.changedAt', 'Changed · {{when}}', { when })
}

/** A switch divider's words: older agent-only rows name agents; newer rows name models, the CLI and when. */
export function harnessSwitchedWords(
  look: Extract<NativeChatNoticeLook, { kind: 'harness-switched' }>,
  t: Translate,
  formatTime: { short: (at: Date) => string; dated: (at: Date) => string }
): {
  from: string
  to: string
  viaCli: string | null
  time: string | null
  accessibilityLabel: string
} {
  const origin = look.changedBy
  const legacy = !origin && !look.sameAgent
  const endpoint = (agent: string, model?: string, modelLabel?: string): string =>
    legacy ? mobileTuiAgentLabel(agent) : harnessSwitchModelLabel(agent, model, modelLabel)
  const from = endpoint(look.fromAgent, look.fromModel, look.fromModelLabel)
  const to = endpoint(look.toAgent, look.toModel, look.toModelLabel)
  const sentence = t('chat.notice.harnessSwitched', 'Switched from {{from}} to {{to}}', {
    from,
    to
  })
  const viaCli = origin?.via === 'cli' ? t('chat.harnessSwitch.viaCli', 'via CLI') : null
  const at = origin ? new Date(origin.at) : null
  const valid = at && !Number.isNaN(at.getTime()) ? at : null
  const changed = valid ? changedWords(t, origin?.via, formatTime.dated(valid)) : null
  return {
    from,
    to,
    viaCli,
    time: valid ? formatTime.short(valid) : null,
    accessibilityLabel: [sentence, changed ?? viaCli].filter(Boolean).join(' · ')
  }
}
