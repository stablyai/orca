import type {
  ManagedDataAccountProvider,
  ManagedDataAccountSummary,
  ManagedDataAccountsState
} from '../../shared/agent-accounts/managed-account-types'
import {
  isLegacyAgentSessionAccountHome,
  isSharedOpenCodeAccountHome,
  type AgentSessionAccountHome
} from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchResult,
  AutomaticAccountSwitchSkip
} from '../providers/accounts/automatic-switch-adapter'
import { isSharedOpenCodeAccount } from './opencode-shared-store'
import { normalizeRuntimePathForComparison } from '../../shared/file-access/cross-platform-path'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { join, relative, resolve } from 'node:path'
import { getManagedDataAccountService, type ManagedDataAccountService } from './service'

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

const PROFILE_PROVIDERS: Record<string, ManagedDataAccountProvider> = {
  opencode: 'opencode',
  opencode2: 'opencode',
  devin: 'devin'
}

type SignInListener = (provider: ManagedDataAccountProvider, id: string, signedIn: boolean) => void
let signInListener: SignInListener | undefined

/** The automatic switch hops on when a profile it moved to fails sign-in, and stops watching it
 *  once a chat there signs in. */
export function onProfileSignIn(listener: SignInListener): void {
  signInListener = listener
}

// Profiles marked signed out, read once per provider and service, and again after any change.
const markedProfiles = new WeakMap<
  ManagedDataAccountService,
  Map<ManagedDataAccountProvider, Set<string>>
>()
function marked(
  service: ManagedDataAccountService,
  provider: ManagedDataAccountProvider
): Set<string> {
  let byProvider = markedProfiles.get(service)
  if (!byProvider) {
    const fresh = new Map<ManagedDataAccountProvider, Set<string>>()
    byProvider = fresh
    markedProfiles.set(service, fresh)
    service.onChanged(() => fresh.clear())
  }
  let ids = byProvider.get(provider)
  if (!ids) {
    const accounts = service.list(provider).accounts
    ids = new Set(
      accounts.filter((a) => a.signedOutAt !== undefined).map((a) => a.id.toLowerCase())
    )
    byProvider.set(provider, ids)
  }
  return ids
}

/** A saved profile's data folder is `<root>/<provider>/<id>/data`; nothing is read to find it. */
export function profileOfDataHome(
  provider: ManagedDataAccountProvider,
  path: string,
  root: string
): string | undefined {
  const inside = relative(join(root, provider), path).split(/[\\/]/)
  return inside.length === 2 && inside[1] === 'data' && /^[0-9a-f-]{36}$/i.test(inside[0])
    ? inside[0].toLowerCase()
    : undefined
}

/** Devin on Windows reads its profile from %APPDATA%; everything else from XDG_DATA_HOME. */
export function launchDataHome(
  agent: string,
  env: Readonly<Record<string, string>> | undefined,
  platform: NodeJS.Platform
): string | undefined {
  return agent === 'devin' && platform === 'win32' ? env?.APPDATA : env?.XDG_DATA_HOME
}

/** A chat on a saved profile opened signed in, or failed because it is signed out: the profile is
 *  marked signed out until it signs in again. Only a failure Orca saw marks it. */
export function noteProfileSignInForAccount(
  provider: ManagedDataAccountProvider,
  accountId: string,
  signedIn: boolean
): void {
  const id = accountId.toLowerCase()
  if (!id) {
    return
  }
  try {
    if (signedIn) {
      signInListener?.(provider, id, true)
    }
    const service = getManagedDataAccountService()
    if (marked(service, provider).has(id) !== signedIn) {
      return
    }
    void service
      .markSignedOut(provider, id, signedIn ? undefined : Date.now())
      .then(() => (signedIn ? undefined : signInListener?.(provider, id, false)))
      .catch(() => {})
  } catch {
    // A launch Orca can't place on a saved profile marks nothing.
  }
}

export function noteProfileSignIn(
  agent: string,
  env: Readonly<Record<string, string>> | undefined,
  signedIn: boolean
): void {
  const provider = PROFILE_PROVIDERS[agent]
  const path = launchDataHome(agent, env, process.platform)
  if (!provider || !path) {
    return
  }
  try {
    const root = resolve(getAppEnvironment().getPath('userData'), 'managed-data-accounts')
    const id = profileOfDataHome(provider, path, root)
    if (id) {
      noteProfileSignInForAccount(provider, id, signedIn)
    }
  } catch {
    // A launch Orca can't place on a saved profile marks nothing.
  }
}

export function sharedOpenCodeSwitchResult(
  provider: ManagedDataAccountProvider,
  cuts: readonly AutomaticAccountSwitchCut[],
  destination: ManagedDataAccountSummary,
  movedFrom: string,
  continueEnabled: boolean,
  staysOn: (list: readonly AutomaticAccountSwitchCut[], to: string) => AutomaticAccountSwitchSkip[]
): AutomaticAccountSwitchResult | undefined {
  if (provider !== 'opencode' || !continueEnabled || !isSharedOpenCodeAccount(destination)) {
    return undefined
  }
  const ok = cuts.filter((c) => {
    if (c.subject) {
      return (
        c.subject.resumes === true &&
        (!modelIntegration('opencode', c.subject.model) ||
          destination.integrations.includes(modelIntegration('opencode', c.subject.model)!))
      )
    }
    return (
      isSharedOpenCodeAccountHome(c.home) &&
      (!modelIntegration('opencode', c.record?.options?.model) ||
        destination.integrations.includes(modelIntegration('opencode', c.record?.options?.model)!))
    )
  })
  if (ok.length === 0) {
    return undefined
  }
  const rest = cuts.filter((c) => !ok.includes(c))
  return {
    ...ok[0],
    movedFrom,
    movedTo: destination.label,
    handled: ok,
    ...(rest.length ? { skippedReasons: staysOn(rest, destination.label) } : {})
  }
}
