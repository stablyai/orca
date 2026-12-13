import { readFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { z } from 'zod'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import type {
  ManagedDataAccountProvider,
  ManagedDataAccountsState
} from '../../shared/agent-accounts/managed-account-types'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import {
  isLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { normalizeRuntimePathForComparison } from '../../shared/file-access/cross-platform-path'
import { writeSecureFileAsync } from '../../shared/secure-storage/secure-file-async-write'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import type { ManagedDataAccountService } from './service'

/** Resolves the saved profile a chat's launch ran on, from one read of the profile list;
 *  undefined for the user's own store or another home. */
export function profileResolver(
  provider: ManagedDataAccountProvider,
  state: ManagedDataAccountsState,
  service: Pick<ManagedDataAccountService, 'environmentForAccount'>
): (home: AgentSessionAccountHome) => string | undefined {
  const byId = new Map(state.accounts.map((a) => [a.id.toLowerCase(), a.id]))
  let byPath: Map<string, string> | undefined
  return (home) => {
    if (!isLegacyAgentSessionAccountHome(home)) {
      const locator = home.locator
      return provider === 'opencode' && locator.kind === 'managed'
        ? byId.get(locator.managedProfileId.toLowerCase())
        : undefined
    }
    byPath ??= new Map(
      state.accounts.flatMap((a) => {
        try {
          const own = service.environmentForAccount(provider, a.id, state).XDG_DATA_HOME
          return [[normalizeRuntimePathForComparison(own), a.id] as const]
        } catch {
          return []
        }
      })
    )
    return byPath.get(normalizeRuntimePathForComparison(home.path))
  }
}

/** OpenCode model ids are `<integration>/<model>`; Devin profiles run every Devin model. */
export const modelIntegration = (provider: ManagedDataAccountProvider, model: string | undefined) =>
  provider === 'opencode' && model?.includes('/') ? model.slice(0, model.indexOf('/')) : undefined

/** What Orca last saw a saved profile do, from launches and turns that ran anyway. */
export type ProfileSignInEvidence = {
  signedInAt?: number
  signedOutAt?: number
  /** Model integrations a successful turn on this profile used (OpenCode). */
  integrations?: string[]
}
export type ProfileObservation = { signedIn: true; integration?: string } | { signedIn: false }

const MAX_INTEGRATIONS = 64
const evidenceSchema = lazyZodSchema(() =>
  z.record(
    z.string(),
    z.object({
      signedInAt: z.number().optional(),
      signedOutAt: z.number().optional(),
      integrations: z.array(z.string()).max(MAX_INTEGRATIONS).optional()
    })
  )
)

/** Signed in only when the latest observation was a success; unknown is never usable. */
export function profileSignedIn(evidence: ProfileSignInEvidence | undefined): boolean | undefined {
  if (evidence?.signedInAt === undefined && evidence?.signedOutAt === undefined) {
    return undefined
  }
  return (evidence.signedInAt ?? -1) > (evidence.signedOutAt ?? -1)
}

type Entries = Record<string, ProfileSignInEvidence>

export class ProfileSignInEvidenceStore {
  private readonly cache = new Map<ManagedDataAccountProvider, Entries>()
  private readonly loads = new Map<ManagedDataAccountProvider, Promise<Entries>>()
  private writes: Promise<unknown> = Promise.resolve()

  /** Bumped on every load and change, so a sweep reconsiders what the evidence now allows. */
  revision = 0

  constructor(readonly root: string) {}

  /** Everything known, once the saved file has loaded. Keys are lower-case profile ids. */
  async read(provider: ManagedDataAccountProvider): Promise<Readonly<Entries>> {
    await this.load(provider)
    return this.cache.get(provider) ?? {}
  }

  load(provider: ManagedDataAccountProvider): Promise<Entries> {
    let pending = this.loads.get(provider)
    if (!pending) {
      pending = readFile(this.path(provider), 'utf8')
        .then((text) => evidenceSchema.parse(JSON.parse(text)))
        .catch((): Entries => ({}))
        .then((loaded) => {
          const entries = { ...loaded, ...this.cache.get(provider) }
          this.cache.set(provider, entries)
          this.revision += 1
          return entries
        })
      this.loads.set(provider, pending)
    }
    return pending
  }

  /** Saves only when the observation changes what the profile is known to do. */
  async note(
    provider: ManagedDataAccountProvider,
    profileId: string,
    observation: ProfileObservation,
    at: number
  ): Promise<void> {
    await this.load(provider)
    profileId = profileId.toLowerCase()
    const entries = { ...this.cache.get(provider) }
    const prior = entries[profileId] ?? {}
    let next: ProfileSignInEvidence
    if (observation.signedIn) {
      const integrations = new Set(prior.integrations)
      if (observation.integration) {
        integrations.add(observation.integration)
      }
      const known =
        profileSignedIn(prior) === true && integrations.size === (prior.integrations?.length ?? 0)
      if (known) {
        return
      }
      next = { ...prior, signedInAt: at, integrations: [...integrations].slice(-MAX_INTEGRATIONS) }
    } else {
      if (profileSignedIn(prior) === false) {
        return
      }
      next = { ...prior, signedOutAt: at }
    }
    entries[profileId] = next
    this.cache.set(provider, entries)
    this.revision += 1
    const path = this.path(provider)
    const write = this.writes.then(() => writeSecureFileAsync(path, JSON.stringify(entries)))
    this.writes = write.catch(() => false)
    if (!(await write.catch(() => false))) {
      console.warn('[managed-data-accounts] Could not save profile sign-in evidence.')
    }
  }

  private path(provider: ManagedDataAccountProvider): string {
    return join(this.root, provider, 'sign-in-evidence.json')
  }
}

let instance: { root: string; store: ProfileSignInEvidenceStore } | undefined

export function getProfileSignInEvidence(): ProfileSignInEvidenceStore {
  const root = resolve(getAppEnvironment().getPath('userData'), 'managed-data-accounts')
  if (instance?.root !== root) {
    instance = { root, store: new ProfileSignInEvidenceStore(root) }
  }
  return instance.store
}

const PROFILE_PROVIDERS: Record<string, ManagedDataAccountProvider> = {
  opencode: 'opencode',
  opencode2: 'opencode',
  devin: 'devin'
}

/** The saved profile a launch ran on, read from its home alone: an OpenCode profile names its id,
 *  a Devin profile's data folder is `<root>/devin/<id>/data`. Nothing is read from disk. */
export function profileOfHome(
  provider: ManagedDataAccountProvider,
  home: AgentSessionAccountHome,
  root: string
): string | undefined {
  if (!isLegacyAgentSessionAccountHome(home)) {
    return home.locator.kind === 'managed' ? home.locator.managedProfileId : undefined
  }
  const inside = relative(join(root, provider), home.path).split(/[\\/]/)
  return inside.length === 2 && inside[1] === 'data' && /^[0-9a-f-]{36}$/i.test(inside[0])
    ? inside[0]
    : undefined
}

function note(
  agent: string,
  home: AgentSessionAccountHome | undefined,
  observation: (provider: ManagedDataAccountProvider) => ProfileObservation
): void {
  const provider = PROFILE_PROVIDERS[agent]
  const evidence = provider && home ? getProfileSignInEvidence() : undefined
  const profile = evidence && home ? profileOfHome(provider, home, evidence.root) : undefined
  if (evidence && profile) {
    void evidence.note(provider, profile, observation(provider), Date.now()).catch(() => {})
  }
}

/** A turn that succeeded on a saved profile shows it is signed in for that model's integration. */
export function noteProfileTurnSucceeded(record: AgentSessionRecord): void {
  note(record.provider, record.launchedAccount?.accountHome, (provider) => {
    const integration = modelIntegration(provider, record.options?.model)
    return { signedIn: true, ...(integration ? { integration } : {}) }
  })
}

/** A chat on a saved profile that failed to open because it is signed out. */
export function noteProfileSignedOut(
  agent: string,
  env: Readonly<Record<string, string>> | undefined
): void {
  const path = launchDataHome(agent, env, process.platform)
  note(agent, path ? { variable: 'XDG_DATA_HOME', path } : undefined, () => ({ signedIn: false }))
}

/** Devin on Windows reads its profile from %APPDATA%; everything else from XDG_DATA_HOME. */
export function launchDataHome(
  agent: string,
  env: Readonly<Record<string, string>> | undefined,
  platform: NodeJS.Platform
): string | undefined {
  return agent === 'devin' && platform === 'win32' ? env?.APPDATA : env?.XDG_DATA_HOME
}
