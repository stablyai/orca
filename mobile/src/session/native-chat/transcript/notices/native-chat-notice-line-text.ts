import type { NativeChatTextBlock } from '../../../../../../src/shared/native-chat/native-chat-types'
import { readWholeAgentSessionFailureFact } from '../../../../../../src/shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureSentence } from '../../../../../../src/shared/agent-session/failures/agent-session-failure-words'
import { nativeChatOrcaStopRowText } from '../../../../../../src/shared/native-chat/transcript/continuation/native-chat-orca-stop-words'
import { botCodedText } from '../../../../../../src/shared/bots/bot-failure-copy'
import { TIDY_UP_OFF_NOTE_COPY } from '../../../../../../src/shared/bots/bot-look-around-off-note'
import type { MobileNativeChatNoticeView } from './mobile-native-chat-notice-context'
import { nativeChatOrcaStopSay } from './native-chat-orca-stop-copy'
import { nativeChatRestartNoteText } from './native-chat-restart-note-copy'
import { nativeChatUsageLimitText } from './native-chat-usage-limit-copy'
import { mobileAgentSessionFailureSay } from '../../agent-session/agent-session-failure-copy'
import { mobileAgentSessionWriteNoticeText } from '../../agent-session/agent-session-write-notice-copy'
import { selectionPauseWayOut } from '../../../../../../src/shared/agent-session/failures/structured-agent-session-rejection-words'
import { joinSentences } from '../../../../../../src/shared/text/sentence-joining'
import type { Translate } from '../../../../i18n/mobile-i18n'
import type { BotContextChange } from '../../../../../../src/shared/bots/bot-context-note'
import {
  mobileReaderResetWords,
  mobileSignInChangeKind
} from '../../agent-session/mobile-reader-reset-words'

const BOT_CONTEXT_WORDS: Record<BotContextChange, (t: Translate) => string> = {
  soul: (t) => t('chat.botContext.soul', 'Updated soul applied'),
  memory: (t) => t('chat.botContext.memory', 'Memory edited outside this chat')
}

// The phone always reads its Orca host as remote.
export function noticeLineText(
  notice: NativeChatTextBlock,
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
  if (failure?.kind === 'usageLimitReached') {
    return nativeChatUsageLimitText(failure.usageLimit, names.agentName, t)
  }
  // Only reword text fully described by its fact; other host text stays as written.
  const context = { agentName: names.agentName, usageLimitReset: mobileReaderResetWords }
  const surface =
    failure &&
    [
      'savedConversationMissing',
      'claudeBackgroundSessionOwned',
      'pluginInputRequired',
      'modelUnavailable',
      'providerUnavailable',
      'providerSafetyStopped',
      'providerResponseFailed',
      'permissionCheckUnavailable',
      'compactionFailed',
      'compactionUnconfirmed',
      'sessionRestoredWithHistory'
    ].includes(failure.kind)
      ? (['row', 'rejection'] as const).find(
          (candidate) => notice.text === agentSessionFailureSentence(failure, candidate, context)
        )
      : // Its fact says it all, so its words never depend on matching clock-dependent host text.
        failure && mobileSignInChangeKind(failure.kind)
        ? 'row'
        : undefined
  if (!failure || !surface) {
    return nativeChatRestartNoteText(notice.text, t) ?? notice.text
  }
  const sentence = agentSessionFailureSentence(
    failure,
    surface,
    context,
    mobileAgentSessionFailureSay(t)
  )
  // The phone has no picker button on the line, so a paused send's line says how it sends.
  const wayOut = selectionPauseWayOut(failure)
  return wayOut
    ? joinSentences([sentence, mobileAgentSessionWriteNoticeText([wayOut], t)])
    : sentence
}
