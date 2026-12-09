// What a change of agy's own login on this host invalidates: the model lists taken with it and
// the checks that vouched for it.

import { join } from 'node:path'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { getAntigravityAccountService } from '../../../../antigravity/native-account-host'
import { antigravityAgyOrcaAccountHome } from '../../../../antigravity/antigravity-agy-orca-home'
import { ANTIGRAVITY_CHAT_HOME_FOLDER } from '../../../../antigravity/antigravity-chat-home'
import { agentModelCatalogFingerprint } from '../../../../native-chat/agent-model-catalog/agent-model-catalog-fingerprint'
import { agentModelCatalogStore } from '../../../../native-chat/agent-model-catalog/agent-model-catalog-store'
import { getProfileUserDataPath } from '../../../../orca-profiles/profile-storage-paths'
import {
  noteAgyLoginChanged,
  noteAntigravityAgySignedIn,
  savedChatAuthUsesAgyLogin
} from '../../../../antigravity/antigravity-chat-route'
import {
  antigravityHostCatalogFingerprints,
  forgetAntigravityHostAcpChecks
} from '../../../../antigravity/antigravity-host-acp'
import { sharedAgyLaunchHome, type AgyLaunchSettingsRuntime } from './antigravity-chat-backend'
import type { AntigravityAccountTarget } from '../../../../../shared/agent-accounts/antigravity/antigravity-account-types'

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
  options?: { signedIn?: boolean }
): void {
  noteAgyLoginChanged()
  if (options?.signedIn) {
    const antigravityChatAuth = runtime.requireStore().getSettings().antigravityChatAuth
    if (savedChatAuthUsesAgyLogin(antigravityChatAuth)) {
      noteAntigravityAgySignedIn({ antigravityChatAuth }, { publish: false })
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
  target: AntigravityAccountTarget
): Promise<void> {
  await runtime
    .getUsageRateLimits?.()
    ?.syncAntigravityAccountsSnapshot(target, { refreshIfActiveChanged: true })
    .catch(() => {})
}

export async function handleInAppAgySignedIn(
  intent: string,
  saveCurrentLogin: () => Promise<void>
): Promise<void> {
  // Invalidate cached keychain cdat for every sign-in intent before optionally saving the new login (#60744).
  try {
    await (
      await getAntigravityAccountService({ runtime: 'host' })
    ).invalidateVerifiedKeychainRevision()
  } catch {
    // Non-fatal: do not abort post-sign-in save/refresh if the host account service failed to initialize.
  }
  if (intent === 'changeAccount') {
    await saveCurrentLogin()
  }
}

export async function refreshAntigravityUsageAfterSignIn(
  runtime: OrcaRuntimeService,
  outgoingAccountId: string | null
): Promise<void> {
  await runtime
    .getUsageRateLimits?.()
    ?.refreshForAntigravityAccountChange(
      { runtime: 'host', wslDistro: null },
      outgoingAccountId ? { outgoingAccountId } : undefined
    )
    .catch(() => {})
}
