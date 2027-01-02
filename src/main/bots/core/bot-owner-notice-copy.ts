// Owner notices (a banner here and a phone push) in this host's UI language, as its other
// notifications are; a headless host sends the English.
import { englishTranslate } from '#shared/i18n/english-translate'
import { getRuntimeDesktopSurface } from '../../runtime/construction/runtime-desktop-surface'

const BOT_OWNER_NOTICE_COPY = {
  replyOverdue: 'Reply overdue',
  replySenderUnavailable:
    'The sending chat cannot check {{id}}. The request has been open for {{seconds}}s.',
  couldNotFinish: "{{bot}} couldn't finish",
  turnEnded: '"{{automation}}" ended before it finished.',
  notDelivered: '"{{automation}}" couldn\'t deliver its result.',
  folderMissing: '"{{automation}}" couldn\'t start because the bot\'s folder is missing.',
  sessionRefused: '"{{automation}}" couldn\'t start.',
  askedYou: '{{bot}} asked you',
  accessAsked: '{{person}} asked to use {{bot}}',
  answerNotSent: "{{bot}}'s answer didn't reach {{app}}",
  answerRefused: '{{app}} refused it. The answer is in Orca.',
  answerLate: '{{app}} is not taking it yet. Orca keeps trying for a day.',
  answerTooOld: '{{app}} did not take it within a day. The answer is in Orca.',
  answerMayMiss: "Part of {{bot}}'s answer may be missing in {{app}}",
  answerUnsure: '{{app}} did not confirm this part:',
  chatStopped: '{{bot}} stopped in a direct chat in {{app}}',
  chatClosed:
    'Somebody joined it, so the bot no longer reads or writes there. To go on together, make a new group with the bot.',
  webhookNeedsLook: "{{bot}}'s webhook needs a look",
  webhookRefusals:
    '"{{automation}}" refused {{refused}} calls in the last 10 minutes. If you don\'t expect them, pause it.',
  webhookHourlyCap:
    '"{{automation}}" reached its {{limit}} runs an hour; more calls wait. To stop them, pause it.'
} as const

export type BotOwnerNoticeCode = keyof typeof BOT_OWNER_NOTICE_COPY

export function botOwnerNoticeText(
  code: BotOwnerNoticeCode,
  values: Record<string, string | number>
): string {
  const english = BOT_OWNER_NOTICE_COPY[code]
  const translate = getRuntimeDesktopSurface().translateNotification
  return translate
    ? translate(`bots.notices.${code}`, english, values)
    : englishTranslate(code, english, values)
}
