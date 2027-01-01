// What a change of agy's own login on this host invalidates: the model lists taken with it and
// the checks that vouched for it.

import { join } from 'node:path'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { antigravityAgyOrcaAccountHome } from '../../../../antigravity/orca-home/antigravity-agy-orca-home'
import { ANTIGRAVITY_CHAT_HOME_FOLDER } from '../../../../antigravity/chat/antigravity-chat-home'
import { agentModelCatalogFingerprint } from '../../../../native-chat/agent-model-catalog/agent-model-catalog-fingerprint'
import { agentModelCatalogStore } from '../../../../native-chat/agent-model-catalog/agent-model-catalog-store'
import { getProfileUserDataPath } from '../../../../orca-profiles/profile-storage-paths'
import {
  noteAgyLoginChanged,
  noteAntigravityAgySignedIn,
  savedChatAuthUsesAgyLogin
} from '../../../../antigravity/chat/antigravity-chat-route'
import {
  antigravityHostCatalogFingerprints,
  forgetAntigravityHostAcpChecks
} from '../../../../antigravity/acp/antigravity-host-acp'
import { sharedAgyLaunchHome, type AgyLaunchSettingsRuntime } from './antigravity-chat-backend'
import type { AntigravityAccountTarget } from '#shared/agent-accounts/antigravity/antigravity-account-types'
import { getAntigravityAccountService } from '../../../../antigravity/accounts/native-account-host'

function antigravityOrcaHomeCatalogFingerprints(): string[] {
  const data = getProfileUserDataPath()
  return [
    antigravityAgyOrcaAccountHome(data),
    { variable: 'GEMINI_HOME', path: join(data, ANTIGRAVITY_CHAT_HOME_FOLDER) }
  ].map((accountHome) =>
    agentModelCatalogFingerprint({ agent: 'antigravity', accountHome, wslDistro: null })
  )
}

/** What agy's own login served: the model lists taken with it, the chats running on it, and the
 *  checks that vouched for it. The catalog of the HOME chats launch with goes once that is known. */
export function forgetAgyLogin(
  runtime: AgyLaunchSettingsRuntime,
  options?: {
    signedIn?: boolean
    command?: string
    prefixArgs?: readonly string[]
    env?: Readonly<Record<string, string>>
    envToDelete?: readonly string[]
  }
): void {
  noteAgyLoginChanged()
  if (options?.signedIn) {
    const settings = runtime.requireStore().getSettings()
    const antigravityChatAuth = settings.antigravityChatAuth
    if (savedChatAuthUsesAgyLogin(antigravityChatAuth)) {
      noteAntigravityAgySignedIn(
        {
          antigravityChatAuth,
          command: options.command,
          prefixArgs: options.prefixArgs,
          env: options.env,
          envToDelete: options.envToDelete,
          defaultEnv: settings.agentDefaultEnv?.antigravity
        },
        { publish: !options.command }
      )
    }
  }
  const launchHome = sharedAgyLaunchHome(runtime)
  // Orca's homes list with agy's Google login too (Enterprise, the retired server's chats).
  const own = [...antigravityHostCatalogFingerprints(), ...antigravityOrcaHomeCatalogFingerprints()]
  agentModelCatalogStore.forgetSeenRows(own)
  agentModelCatalogStore.clearAgentUnavailable('antigravity', 'notSignedIn')
  // A listing started after the change, such as a Refresh, is already the new login's.
  const before = agentModelCatalogStore.runningListings()
  void launchHome.then((home) => {
    const launch = home ? antigravityHostCatalogFingerprints(home) : []
    agentModelCatalogStore.forgetSeenRows(
      launch.filter((key) => !own.includes(key)),
      before
    )
  })
  // The cached answer vouched for the previous login.
  forgetAntigravityHostAcpChecks()
}

export async function syncAntigravityUsageAfterAccountMutation(
  runtime: OrcaRuntimeService,
  target: AntigravityAccountTarget,
  usageMenu = false
): Promise<void> {
  await runtime.parts.host.accounts
    .usageRateLimits()
    ?.syncAntigravityAccountsSnapshot(target, {
      refreshIfActiveChanged: true,
      ...(usageMenu ? { origin: 'usage-menu' as const } : {})
    })
    .catch(() => {})
}

export async function refreshAntigravityUsageAfterSignIn(
  runtime: OrcaRuntimeService,
  outgoingAccountId: string | null
): Promise<void> {
  await runtime.parts.host.accounts
    .usageRateLimits()
    ?.refreshForAntigravityAccountChange(
      { runtime: 'host', wslDistro: null },
      outgoingAccountId ? { outgoingAccountId } : undefined
    )
    .catch(() => {})
}

/** Orca's sign-in had agy rewrite its keychain item in place, so the login read before it no
 *  longer names it. Pre-spawn clears pass `strict: true` so sign-in never runs with stale cache. */
export async function forgetAgyLoginRead(strict = false): Promise<void> {
  try {
    await (await getAntigravityAccountService({ runtime: 'host' })).forgetLogin()
  } catch (error) {
    if (strict) {
      throw error
    }
    console.warn("[antigravity] agy's previous login wasn't forgotten:", error)
  }
}
