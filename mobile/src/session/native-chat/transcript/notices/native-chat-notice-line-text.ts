import {
  isTextBlock,
  type NativeChatBlock,
  type NativeChatDisplayTextBlock,
  type NativeChatTextBlock
} from '../../../../../../src/shared/native-chat/native-chat-types'
import { readWholeAgentSessionFailureFact } from '../../../../../../src/shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureSentence } from '../../../../../../src/shared/agent-session/failures/agent-session-failure-words'
import { quotedProviderDetail } from '../../../../../../src/shared/agent-session/failures/agent-session-failure-quoted-detail'
import { nativeChatHostDetailText } from './native-chat-host-detail-text'
import { nativeChatOrcaStopRowText } from '../../../../../../src/shared/native-chat/transcript/continuation/native-chat-orca-stop-words'
import { botCodedText } from '../../../../../../src/shared/bots/bot-failure-copy'
import { TIDY_UP_OFF_NOTE_COPY } from '../../../../../../src/shared/bots/bot-look-around-off-note'
import type { MobileNativeChatNoticeView } from './mobile-native-chat-notice-context'
import { nativeChatOrcaStopSay } from './native-chat-orca-stop-copy'
import { nativeChatRestartNoteText } from './native-chat-restart-note-copy'
import { hostCopyStatusRowText } from '../../host-copy-text'
import { nativeChatUsageLimitText } from './native-chat-usage-limit-copy'
import { mobileAgentSessionFailureSay } from '../../agent-session/agent-session-failure-copy'
import type { Translate } from '../../../../i18n/mobile-i18n'
import type { BotContextChange } from '../../../../../../src/shared/bots/bot-context-note'

const BOT_CONTEXT_WORDS: Record<BotContextChange, (t: Translate) => string> = {
  soul: (t) => t('chat.botContext.soul', 'Updated soul applied'),
  memory: (t) => t('chat.botContext.memory', 'Memory edited outside this chat')
}

/** A system row with no notice block, e.g. a provider fallback row, read as one quiet line. */
export function quietNoticeText(blocks: readonly NativeChatBlock[], t: Translate): string {
  return blocks
    .filter(isTextBlock)
    .map((block) => hostCopyStatusRowText(block, t) ?? block.text)
    .join('\n')
}

// The phone always reads its Orca host as remote.
export function noticeLineText(
  notice: NativeChatDisplayTextBlock,
  names: MobileNativeChatNoticeView,
  t: Translate
): string {
  if (notice.botContext) {
    return notice.botContext.changed.map((change) => BOT_CONTEXT_WORDS[change](t)).join(' · ')
  }
  if (notice.tidyUp) {
    const changes = t('chat.tidyUp.changes', '{{count}} changes', {
      count: notice.tidyUp.changes,
      defaultValue_one: '{{count}} change'
    })
    return `${t('chat.tidyUp.tidiedMemory', 'Tidied memory')} · ${changes}`
  }
  if (notice.orcaStop) {
    const say = nativeChatOrcaStopSay(t)
    return nativeChatOrcaStopRowText(
      notice.orcaStop.cause,
      names.hostName ?? say('unnamedServer'),
      { continueAvailable: names.continuation?.continueAvailable === true, remoteHost: true },
      say
    )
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
    const { count, error, failure } = notice.tidyUpOff
    return t('chat.tidyUpOff.turnedOff', TIDY_UP_OFF_NOTE_COPY.turnedOffOther, {
      count,
      error: botCodedText(error, failure, t),
      defaultValue_one: TIDY_UP_OFF_NOTE_COPY.turnedOffOne
    })
  }
  const failure = readWholeAgentSessionFailureFact(notice.failure)
  if (notice.restartFailureId && failure?.kind === 'notSignedIn') {
    return t(
      'chat.restartNote.signIn',
      "Orca couldn't continue this chat after the restart. Sign in to {{agent}}, then send a message to continue.",
      {
        agent: names.agentName || t('session.nativeChatRenderData.defaultAgentLabel', 'the agent')
      }
    )
  }
  if (failure?.kind === 'usageLimitReached') {
    return nativeChatUsageLimitText(failure.usageLimit, names.agentName, t)
  }
  // Only reword text fully described by its fact; other host text stays as written.
  const context = { agentName: names.agentName }
  const surface =
    failure &&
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
      'compactionFailed',
      'compactionUnconfirmed',
      'sessionRestoredWithHistory',
      'sessionReplacedForMcpServers'
    ].includes(failure.kind)
      ? (['row', 'rejection'] as const).find(
          (candidate) => notice.text === agentSessionFailureSentence(failure, candidate, context)
        )
      : undefined
  return failure && surface
    ? agentSessionFailureSentence(failure, surface, context, mobileAgentSessionFailureSay(t))
    : (nativeChatRestartNoteText(notice.text, t) ?? hostCopyStatusRowText(notice, t) ?? notice.text)
}

/** A restart row's Details lead with the failed start's cause; other notices keep the raw detail. */
export function noticeDetailText(
  notice: NativeChatTextBlock,
  detail: string | undefined,
  names: MobileNativeChatNoticeView,
  t: Translate
): string | undefined {
  const failure = readWholeAgentSessionFailureFact(notice.failure)
  if (!failure || nativeChatRestartNoteText(notice.text, t) === undefined) {
    return detail
  }
  const cause = agentSessionFailureSentence(
    failure,
    'row',
    { agentName: names.agentName, retryControl: true },
    mobileAgentSessionFailureSay(t)
  )
  const shown = detail && nativeChatHostDetailText(detail, t)
  // A cause that quotes the provider's words already says them.
  return shown && !cause.includes(quotedProviderDetail(shown)) ? `${cause}\n\n${shown}` : cause
}
