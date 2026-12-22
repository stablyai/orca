// What the person reads before a message goes out: all of it, since the schemas refuse what won't fit.
import { toSafeDisplayLine } from '../../../shared/text/display-text-safety'
import type { SendOnceQuestion } from './orchestration-bridge-approval'
import type { OrchestrationBridgeGrant } from './orchestration-bridge-grants'
import type { BridgeTarget } from './orchestration-bridge-targets'

const MAX_LINE = 200

/** A reply's subject is another agent's text and a path is the disk's, so neither may add a line. */
function displayLine(value: string): string {
  const characters = Array.from(toSafeDisplayLine(value))
  return characters.length > MAX_LINE
    ? `${characters.slice(0, MAX_LINE).join('')}…`
    : characters.join('')
}

export function sendOnceQuestion(
  grant: OrchestrationBridgeGrant,
  { bot }: BridgeTarget,
  of: { type: string; subject: string; body: string }
): SendOnceQuestion {
  return {
    message: `Send this message to ${bot.name} once?`,
    detail: [
      `From: Codex chat in ${displayLine(grant.workspacePath)}`,
      `To: bot:${bot.name}`,
      `Type: ${of.type}`,
      `Subject: ${displayLine(of.subject)}`,
      '',
      of.body
    ].join('\n')
  }
}
