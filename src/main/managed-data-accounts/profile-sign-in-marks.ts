import type {
  ManagedDataAccountProvider,
  ManagedDataAccountsState
} from '../../shared/agent-accounts/managed-account-types'
import {
  isLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { normalizeRuntimePathForComparison } from '../../shared/file-access/cross-platform-path'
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

let signedOutListener: ((provider: ManagedDataAccountProvider, id: string) => void) | undefined

/** The automatic switch hops onward when a profile it moved to turns out signed out. */
export function onProfileSignedOut(
  listener: (provider: ManagedDataAccountProvider, id: string) => void
): void {
  signedOutListener = listener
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
    const service = getManagedDataAccountService()
    const state = service.list(provider)
    const id = profileResolver(provider, state, service)({ variable: 'XDG_DATA_HOME', path })
    const marked = state.accounts.find((account) => account.id === id)?.signedOutAt !== undefined
    if (!id || marked !== signedIn) {
      return
    }
    void service
      .markSignedOut(provider, id, signedIn ? undefined : Date.now())
      .then(() => (signedIn ? undefined : signedOutListener?.(provider, id)))
      .catch(() => {})
  } catch {
    // A launch Orca can't place on a saved profile marks nothing.
  }
}
