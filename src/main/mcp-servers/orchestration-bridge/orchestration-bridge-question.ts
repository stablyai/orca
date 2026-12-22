// What the person reads before a message goes out: all of it, since the schemas refuse what won't fit.
import { toSafeDisplayLine } from '../../../shared/text/display-text-safety'
import type { SendOnceQuestion } from './orchestration-bridge-approval'
import type { OrchestrationBridgeGrant } from './orchestration-bridge-grants'
import { BridgeRefusal, dialogRowsOf, marksCoverText } from './orchestration-bridge-schemas'
import type { BridgeTarget } from './orchestration-bridge-targets'

const MAX_LINE = 200
// The dialog never scrolls, so past this its buttons could fall off a laptop screen.
const MAX_DIALOG_ROWS = 30

/** A reply's subject is another agent's text and a path is the disk's, so neither may add a line. */
function displayLine(value: string): string {
  const line = toSafeDisplayLine(value)
  // Letter by letter, so one covering mark doesn't cost the line its vowel signs.
  const trimmed = line.replace(/(?:^|\P{M})[\p{M}\u200c\u200d]+/gu, (letter) =>
    marksCoverText(letter) ? letter.replace(/\p{M}/gu, '') : letter
  )
  const characters = Array.from(marksCoverText(trimmed) ? trimmed.replace(/\p{M}/gu, '') : trimmed)
  return characters.length > MAX_LINE
    ? `${characters.slice(0, MAX_LINE).join('')}…`
    : characters.join('')
}

export function sendOnceQuestion(
  grant: Pick<OrchestrationBridgeGrant, 'workspacePath'>,
  { bot }: { bot: Pick<BridgeTarget['bot'], 'name'> },
  of: { type: string; subject: string; body: string }
): SendOnceQuestion {
  const detail = [
    `From: Codex chat in ${displayLine(grant.workspacePath)}`,
    `To: bot:${bot.name}`,
    `Type: ${of.type}`,
    `Subject: ${displayLine(of.subject)}`,
    '',
    of.body
  ].join('\n')
  if (dialogRowsOf(detail) > MAX_DIALOG_ROWS) {
    throw new BridgeRefusal(
      'invalid_argument',
      'body: too long to show in full with its subject. Shorten it; nothing was sent.'
    )
  }
  return { message: `Send this message to ${bot.name} once?`, detail }
}
