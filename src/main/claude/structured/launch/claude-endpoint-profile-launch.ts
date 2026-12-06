import { chatEndpointProfileEnv } from '../../../endpoint-profiles/endpoint-profile-launch-env'

/** The selected endpoint profile wins over the account's sign-in for this launch; the account
 *  still names the config folder (history, settings, trust). */
export async function applyClaudeEndpointProfile(
  env: Record<string, string>,
  settings: Parameters<typeof chatEndpointProfileEnv>[1],
  bot: boolean
): Promise<void> {
  Object.assign(
    env,
    await chatEndpointProfileEnv('claude', settings, {
      bot,
      logger: { warn: (message) => console.warn(`[endpoint-profiles] ${message}`) }
    })
  )
}
