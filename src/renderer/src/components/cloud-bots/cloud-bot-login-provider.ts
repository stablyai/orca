// Whose login a cloud bot runs on, named the way people know it (DESIGN 13.20): a Claude Code bot
// runs on a member's Claude login, a Codex bot on their Codex login. Every screen that names the
// login reads it from the bot, never assumes Claude.
import type { PolicyView } from '../../../../shared/cloud-bots/cloud-bots-policy-wire'

export type CloudBotLoginAgent = 'claude' | 'codex'

/** The agent a new cloud bot runs: Claude Code until New bot offers a choice (availableHarnesses). */
export const NEW_CLOUD_BOT_AGENT: CloudBotLoginAgent = 'claude'

/** An agent name off the wire (open enum) as one the requests accept; anything new reads as Claude. */
export function cloudBotLoginAgent(agent: string | null | undefined): CloudBotLoginAgent {
  return agent === 'codex' ? 'codex' : 'claude'
}

/** The bot's login agent: its agent-login payer's, else its harness's. */
export function cloudBotPolicyLoginAgent(
  policy: Pick<PolicyView, 'payer' | 'harness'>
): CloudBotLoginAgent {
  return cloudBotLoginAgent(policy.payer.agent ?? policy.harness.agent)
}

/** "Claude" or "Codex", for copy such as "Your {{provider}} login". A product name: not translated. */
export function cloudBotLoginProvider(agent: string | null | undefined): string {
  return cloudBotLoginAgent(agent) === 'codex' ? 'Codex' : 'Claude'
}
