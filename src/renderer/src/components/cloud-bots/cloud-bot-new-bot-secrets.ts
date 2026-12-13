// New bot → Orca Cloud on a build made with secrets (D5). The bot runs there only when its policy grants
// every build-stage secret, so the grants are picked in the form and sent in the create itself: a bot
// never exists on such a build without them. Whether that's possible at all is the server's to say
// (repo options `secretGrants`, connector feature `secret-grants`); when it isn't, the build stays
// unpickable and the form says exactly why.
import type { RepoOptionEnvironment } from './cloud-bot-repo-options'

export type CloudBotNewBotSecrets = {
  /** This server takes grants on a create (both the connector and Sandbox Control say so). */
  grantsUsable: boolean
  /** Build-stage names the picked build needs granted; empty for a build without secrets. */
  required: string[]
  /** `required` names not yet turned on. */
  missing: string[]
}

/** The build-stage names a policy must grant here, as the server listed them. */
export function requiredSecretNames(
  env: Pick<RepoOptionEnvironment, 'hasSecrets' | 'secretNames'>
): string[] {
  return env.hasSecrets ? [...(env.secretNames ?? [])] : []
}

/** A build with secrets is pickable only where grants can be made on the create. */
export function environmentPickable(
  env: Pick<RepoOptionEnvironment, 'hasSecrets'>,
  grantsUsable: boolean
): boolean {
  return !env.hasSecrets || grantsUsable
}

export function newBotSecrets(
  env: Pick<RepoOptionEnvironment, 'hasSecrets' | 'secretNames'> | null,
  granted: readonly string[],
  grantsUsable: boolean
): CloudBotNewBotSecrets {
  const required = env ? requiredSecretNames(env) : []
  const on = new Set(granted)
  return { grantsUsable, required, missing: required.filter((name) => !on.has(name)) }
}

/** The grants a create sends: only where the server takes them, only when there are any. */
export function createGrants(
  granted: readonly string[],
  grantsUsable: boolean
): string[] | undefined {
  const grants = [...new Set(granted)]
  return grantsUsable && grants.length > 0 ? grants : undefined
}
