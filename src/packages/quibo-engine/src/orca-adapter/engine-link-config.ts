import os from 'node:os'
import path from 'node:path'
import type { Actor } from '../contracts/records'
import type { OrcaProfileCloudStatus } from './cloud-guard'
import { DEFAULT_ORG_PROFILES } from './profile-bootstrap'
import type { RuntimeActivationMode } from './runtime-profiles'
import type { OrcaCaller, OrcaRole } from './types'

export type OrcadLinkProfileConfig = {
  readonly enabled: boolean
  readonly orgId: string
  readonly profileId: string
  readonly endpoint: string
  readonly userDataPath: string
  readonly mode: RuntimeActivationMode
  readonly maxWorkers: number
  readonly transport: 'local-socket' | 'websocket'
  readonly token?: string
  readonly timeoutMs?: number
}

function defaultUserDataPath(profileId: string): string {
  return path.join(os.homedir(), 'Library', 'Application Support', 'Quibo Orcad', profileId)
}

function isTruthyFlag(value: unknown): boolean {
  if (value === true || value === 1) {
    return true
  }
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase()
    return (
      normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on'
    )
  }
  return false
}

function readRawLinkOption(options: Record<string, unknown>): Record<string, unknown> | null {
  const raw = options.orcadLink
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    return raw as Record<string, unknown>
  }
  return null
}

/**
 * Resolves per-profile orcad link settings from EngineConfig.options.orcadLink or env vars.
 * Disabled by default unless explicitly opted in via QUIBO_ORCAD_LINK_ENABLED=1 or
 * options.orcadLink.enabled=true. lh-prod is always forced into watch-only (read-only) mode.
 */
export function resolveOrcadLinkConfig(
  options: Record<string, unknown>,
  env: Record<string, string | undefined> = process.env
): OrcadLinkProfileConfig | null {
  const opt = readRawLinkOption(options)
  const enabled =
    opt !== null && 'enabled' in opt
      ? isTruthyFlag(opt.enabled)
      : isTruthyFlag(env.QUIBO_ORCAD_LINK_ENABLED)

  if (!enabled) {
    return null
  }

  const profileId =
    (typeof opt?.profileId === 'string' && opt.profileId.trim()) ||
    env.QUIBO_ORCAD_PROFILE_ID?.trim() ||
    env.ORCA_PROFILE_ID?.trim() ||
    'qb-personal'

  const defaults =
    DEFAULT_ORG_PROFILES.find((p) => p.profileId === profileId) ?? DEFAULT_ORG_PROFILES[1]

  const orgId =
    (typeof opt?.orgId === 'string' && opt.orgId.trim()) ||
    env.QUIBO_ORCAD_ORG_ID?.trim() ||
    defaults.orgId

  const endpoint =
    (typeof opt?.endpoint === 'string' && opt.endpoint.trim()) ||
    env.QUIBO_ORCAD_ENDPOINT?.trim() ||
    defaults.endpoint

  const userDataPath =
    (typeof opt?.userDataPath === 'string' && opt.userDataPath.trim()) ||
    env.QUIBO_ORCAD_USER_DATA_PATH?.trim() ||
    defaultUserDataPath(profileId)

  const requestedMode =
    (typeof opt?.mode === 'string' ? opt.mode : env.QUIBO_RUNTIME_MODE) === 'watch-only'
      ? 'watch-only'
      : 'active'

  // lh-prod stays strictly watch-only (read-only) until explicitly promoted by the owner.
  const mode: RuntimeActivationMode = profileId === 'lh-prod' ? 'watch-only' : requestedMode

  const maxWorkers =
    typeof opt?.maxWorkers === 'number' && Number.isInteger(opt.maxWorkers) && opt.maxWorkers > 0
      ? opt.maxWorkers
      : defaults.maxWorkers

  const transport =
    opt?.transport === 'websocket' || env.QUIBO_ORCAD_TRANSPORT === 'websocket'
      ? 'websocket'
      : 'local-socket'

  const token =
    typeof opt?.token === 'string' ? opt.token : env.QUIBO_ORCAD_TOKEN?.trim() || undefined

  const timeoutMs =
    typeof opt?.timeoutMs === 'number' && opt.timeoutMs > 0 ? opt.timeoutMs : undefined

  return {
    enabled: true,
    orgId,
    profileId,
    endpoint,
    userDataPath,
    mode,
    maxWorkers,
    transport,
    token,
    timeoutMs
  }
}

export function actorToOrcaCaller(actor: Actor, orgId: string): OrcaCaller {
  let role: OrcaRole = 'viewer'
  let source: OrcaCaller['source'] = 'engine'

  if (actor.kind === 'engine') {
    role = 'owner'
    source = 'engine'
  } else if (actor.kind === 'person') {
    source = 'app'
    role = actor.role === 'owner' || actor.role === 'admin' ? 'owner' : 'member'
  } else if (actor.kind === 'machine') {
    source = 'engine'
    if (actor.role === 'owner' || actor.role === 'admin') {
      role = 'owner'
    } else if (actor.role === 'cloud-runner') {
      role = 'bot-worker'
    } else if (actor.role === 'member') {
      role = 'member'
    } else {
      role = 'viewer'
    }
  } else if (actor.kind === 'agent') {
    role = 'bot-worker'
    source = 'bot'
  } else {
    role = 'viewer'
    source = 'engine'
  }

  return {
    memberId: actor.memberId ?? actor.machineId ?? actor.kind,
    orgId,
    role,
    source
  }
}

export function defaultProfileCloudStatus(
  env: Record<string, string | undefined>
): (profileId: string) => OrcaProfileCloudStatus {
  const cloudDisabled = env.ORCA_CLOUD_DISABLED !== '0'
  return (profileId: string) => ({
    profileId,
    orcaCloudSignedIn: !cloudDisabled,
    relayEnabled: !cloudDisabled,
    enabledConnectors: []
  })
}
