import { readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { MAX_HASHED_CONFIG_BYTES } from '../../../native-chat/agent-model-catalog/agent-model-catalog-input-stamp'
import { resolveAbsoluteDirOverride } from '#shared/file-access/absolute-dir-override'
import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'
import { resolveHomeDirOverride } from '../../../filesystem/home-path-expansion'

export const RADIUS_DEFAULT_GATEWAY = 'https://radius.pi.dev'

export type PiRadiusCredential = {
  access: string
  gateway: string
}

export type RadiusAuthMissingReason =
  | 'no-auth-file'
  | 'no-radius-entry'
  | 'expired'
  | 'unsupported-credential'
  | 'invalid'
  | 'too-large'
  | 'gateway-mismatch'

export type RadiusAuthRead =
  | { status: 'ready'; credential: PiRadiusCredential }
  | { status: 'missing'; reason: RadiusAuthMissingReason }

/** Pi's account directory: `PI_CODING_AGENT_DIR` when absolute, else `~/.pi/agent`. */
export function resolvePiAccountDir(
  env: Readonly<Record<string, string | undefined>> = process.env,
  home = homedir()
): string {
  const tildeHome = resolveAbsoluteDirOverride(
    readEnvironmentVariable(env, process.platform === 'win32' ? 'USERPROFILE' : 'HOME'),
    home
  )
  return (
    resolveHomeDirOverride(
      readEnvironmentVariable(env, 'PI_CODING_AGENT_DIR'),
      tildeHome
    ) ?? join(home, '.pi', 'agent')
  )
}

function normalizeGateway(value: string): string | null {
  try {
    const url = new URL(value.includes('://') ? value : `https://${value}`)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      return null
    }
    return url.origin
  } catch {
    return null
  }
}

function gatewayFor(
  entryGateway: unknown,
  env: Readonly<Record<string, string | undefined>>
): { gateway: string } | { reason: 'invalid' | 'gateway-mismatch' } {
  const recorded =
    entryGateway === undefined
      ? null
      : typeof entryGateway === 'string'
        ? normalizeGateway(entryGateway)
        : null
  if (entryGateway !== undefined && !recorded) {
    return { reason: 'invalid' }
  }
  const override = readEnvironmentVariable(env, 'PI_RADIUS_GATEWAY')?.trim()
  const effective = override ? normalizeGateway(override) : null
  if (override && !effective) {
    return { reason: 'invalid' }
  }
  // Pi refuses a credential another gateway issued; never send its token past the recorded origin.
  if (effective && recorded && effective !== recorded) {
    return { reason: 'gateway-mismatch' }
  }
  return { gateway: effective ?? recorded ?? RADIUS_DEFAULT_GATEWAY }
}

/** Presence of Pi's Radius login, without its token, so the reading survives reloads. */
export async function hasPiRadiusLogin(accountDir: string): Promise<boolean> {
  try {
    const authPath = join(accountDir, 'auth.json')
    if ((await stat(authPath)).size > MAX_HASHED_CONFIG_BYTES) {
      return false
    }
    const auth: unknown = JSON.parse((await readFile(authPath, 'utf8')).replace(/^\uFEFF/, ''))
    return (
      auth !== null &&
      typeof auth === 'object' &&
      !Array.isArray(auth) &&
      Object.hasOwn(auth, 'radius')
    )
  } catch {
    return false
  }
}

/** Read Pi's `auth.json.radius` without refreshing, rotating, or writing anything. */
export async function readPiRadiusCredential(
  accountDir: string,
  options: {
    now?: number
    env?: Readonly<Record<string, string | undefined>>
  } = {}
): Promise<RadiusAuthRead> {
  const env = options.env ?? process.env
  const now = options.now ?? Date.now()
  const authPath = join(accountDir, 'auth.json')
  let raw: unknown
  try {
    if ((await stat(authPath)).size > MAX_HASHED_CONFIG_BYTES) {
      return { status: 'missing', reason: 'too-large' }
    }
    raw = JSON.parse((await readFile(authPath, 'utf8')).replace(/^\uFEFF/, ''))
  } catch {
    return { status: 'missing', reason: 'no-auth-file' }
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { status: 'missing', reason: 'invalid' }
  }
  const entry = (raw as Record<string, unknown>).radius
  if (entry === undefined) {
    return { status: 'missing', reason: 'no-radius-entry' }
  }
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
    return { status: 'missing', reason: 'invalid' }
  }
  const credential = entry as Record<string, unknown>
  if (credential.type !== 'oauth') {
    return { status: 'missing', reason: 'unsupported-credential' }
  }
  const access = typeof credential.access === 'string' ? credential.access.trim() : ''
  const expires = credential.expires
  if (!access || typeof expires !== 'number' || !Number.isFinite(expires)) {
    return { status: 'missing', reason: 'invalid' }
  }
  if (expires <= now) {
    return { status: 'missing', reason: 'expired' }
  }
  const gateway = gatewayFor(credential.gateway, env)
  if ('reason' in gateway) {
    return { status: 'missing', reason: gateway.reason }
  }
  return { status: 'ready', credential: { access, gateway: gateway.gateway } }
}
