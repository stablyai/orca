/** Keep the same as `hooks/clean-agent-env.sh`, which does this in the agent's own shell. */
const CREDENTIAL_NAME = /(?:_TOKEN|_KEY|_SECRET)$|PASSWORD/i

export const isCredentialName = (name: string): boolean => CREDENTIAL_NAME.test(name)

/** Empties, for a child that is started with the engine's own environment. */
export function withoutCredentials(
  environment: NodeJS.ProcessEnv = process.env
): Record<string, string> {
  const names = Object.keys(environment).filter(isCredentialName)
  return Object.fromEntries([...names, 'SSH_AUTH_SOCK'].map((name) => [name, '']))
}
