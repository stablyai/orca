import { chatEndpointProfileEnv } from '../../../endpoint-profiles/endpoint-profile-launch-env'

/** The selected endpoint profile wins over the account's sign-in for this launch; the account
 *  still names the config folder (history, settings, trust). The chat keeps the profile and
 *  automation flag of its first launch. */
export async function applyClaudeEndpointProfile(
  env: Record<string, string>,
  basis: { commandSettings(): Parameters<typeof chatEndpointProfileEnv>[1] },
  tools: { botId: string | null },
  identity: { sessionId: string }
): Promise<void> {
  Object.assign(
    env,
    await chatEndpointProfileEnv('claude', basis.commandSettings(), {
      bot: tools.botId !== null,
      sessionId: identity.sessionId,
      logger: { warn: (message) => console.warn(`[endpoint-profiles] ${message}`) }
    })
  )
}
