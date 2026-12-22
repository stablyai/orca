// What the person reads before a message goes out.
import type { SendOnceQuestion } from './orchestration-bridge-approval'
import type { OrchestrationBridgeGrant } from './orchestration-bridge-grants'
import type { BridgeTarget } from './orchestration-bridge-targets'

const SHOWN_START = 1_200
const SHOWN_END = 300

export function sendOnceQuestion(
  grant: OrchestrationBridgeGrant,
  { bot }: BridgeTarget,
  of: { type: string; subject: string; body: string }
): SendOnceQuestion {
  const chars = Array.from(of.body)
  const hidden = chars.length - SHOWN_START - SHOWN_END
  const body =
    hidden > 0
      ? `${chars.slice(0, SHOWN_START).join('')}\n\n[… ${hidden} of ${chars.length} characters not shown …]\n\n${chars.slice(-SHOWN_END).join('')}`
      : of.body
  return {
    message: `Send this message to ${bot.name} once?`,
    detail: [
      `From: Codex chat in ${grant.workspacePath}`,
      `To: bot:${bot.name}`,
      `Type: ${of.type}`,
      `Subject: ${of.subject}`,
      '',
      body
    ].join('\n')
  }
}
