import { z } from 'zod'
import { withoutLeadingTerminalEscapes } from '#shared/json-stream/terminal-escape-prefix'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'

export const KIRO_WHOAMI_ARGS = ['whoami', '--format', 'json'] as const

const MAX_IDENTITY_LENGTH = 320

const LOGIN_METHODS = new Map([
  ['builderid', 'Builder ID'],
  ['iamidentitycenter', 'IAM Identity Center'],
  ['externalidp', 'External IdP'],
  ['apikey', 'API key'],
  ['socialgoogle', 'Google'],
  ['socialgithub', 'GitHub']
])

const whoamiSchema = lazyZodSchema(() =>
  z.looseObject({
    account: z.unknown().optional(),
    accountType: z.string().nullish(),
    email: z.string().nullish()
  })
)

export type KiroWhoami =
  | { signedIn: false }
  | { signedIn: true; email: string | null; loginMethod: string | null }

function identity(value: string | null | undefined): string | null {
  return value?.trim().slice(0, MAX_IDENTITY_LENGTH) || null
}

/** Null when `stdout` holds no answer `kiro-cli whoami --format json` gives. */
export function parseKiroWhoami(stdout: string): KiroWhoami | null {
  // An IAM Identity Center sign-in follows the JSON line with a plain-text `Profile:` block.
  const line = withoutLeadingTerminalEscapes(stdout.trimStart())
    .split('\n')
    .find((candidate) => candidate.startsWith('{'))
  if (line === undefined) {
    return null
  }
  let json: unknown
  try {
    json = JSON.parse(line)
  } catch {
    return null
  }
  const parsed = whoamiSchema.safeParse(json)
  if (!parsed.success) {
    return null
  }
  const { account, accountType, email } = parsed.data
  if (account === null) {
    return { signedIn: false }
  }
  const type = identity(accountType)
  const address = identity(email)
  if (!type && !address) {
    return null
  }
  return {
    signedIn: true,
    email: address,
    loginMethod: type && (LOGIN_METHODS.get(type.toLowerCase()) ?? type)
  }
}
