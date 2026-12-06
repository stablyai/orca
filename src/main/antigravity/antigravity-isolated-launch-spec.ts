import type { AcpAccountBinding } from '../acp/launch/acp-account-binding'
import type { AcpLaunchSpec, AcpPreparedLogin } from '../acp/launch/acp-launch-contract'
import { resolveAntigravityChatAuthConfig } from '../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import {
  requireLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { ANTIGRAVITY_ACP_HOME } from '../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { AcpListingRefused } from '../acp/discovery/acp-listing-account'
import { credentialFileExists } from '../credentials/credential-file-io'
import { AgentSessionAcquisitionRefusal } from '../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { scrubAgyOrcaHomeEnvironment } from './antigravity-agy-orca-home-environment'
import {
  antigravityAgyOrcaAccountHome,
  prepareAntigravityOverrideAuth
} from './antigravity-agy-orca-home'
import {
  applyAntigravityAccountProxyEnv,
  type ResolvedAntigravityAccountProxy
} from './antigravity-account-proxy-env'
import {
  antigravityChatRunsOnAgyHome,
  savedChatAuthOverridesAgyHost,
  savedChatAuthUsesAgyLogin
} from './antigravity-chat-route'
import {
  antigravityAccountIdFromIsolatedHome,
  antigravityIsolatedFileStorageEnv,
  antigravityIsolatedProfileAccountHome,
  hydrateAntigravityIsolatedProfile,
  isAntigravityIsolatedProfileHome
} from './antigravity-isolated-profile'
import { antigravityHostAccountHome } from './antigravity-host-acp'
import { agySessionModelDiscovery } from './agy-session-model-discovery'
import { antigravityBillingAccountId } from './agy-usage-limit-accounts'
import { getAntigravityAccountService, getAntigravityAccountVaultPath } from './native-account-host'

const PROXY_ENV_PATCH_KEYS = [
  'HTTP_PROXY',
  'http_proxy',
  'HTTPS_PROXY',
  'https_proxy',
  'ALL_PROXY',
  'all_proxy',
  'NO_PROXY',
  'no_proxy'
] as const

/** Builds Fail-Closed proxy envPatch/envToDeletePatch for a saved account (throws on invalid proxy). */
export function proxyPatchForAccount(
  env: Readonly<Record<string, string>>,
  envToDelete: readonly string[],
  proxy: ResolvedAntigravityAccountProxy | null,
  purpose: 'chat' | 'listing'
): Pick<AcpPreparedLogin, 'envPatch' | 'envToDeletePatch'> | null {
  if (!proxy) {
    return null
  }
  if (proxy.kind === 'invalid') {
    throw purpose === 'listing'
      ? new AcpListingRefused(proxy.message)
      : new AgentSessionAcquisitionRefusal(proxy.message, 'providerStartFailed', 'managed')
  }
  try {
    const proxied = applyAntigravityAccountProxyEnv(env, envToDelete, proxy, process.platform)
    const envPatch: Record<string, string> = {}
    for (const key of PROXY_ENV_PATCH_KEYS) {
      if (proxied.env[key] !== undefined) {
        envPatch[key] = proxied.env[key]!
      }
    }
    const deletedKeys = Object.keys(env).filter((key) => !(key in proxied.env))
    const envToDeletePatch = [...new Set([...deletedKeys, ...proxied.envToDelete])].filter(
      (key) => !(key in envPatch)
    )
    return {
      envPatch,
      ...(envToDeletePatch.length > 0 ? { envToDeletePatch } : {})
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw purpose === 'listing'
      ? new AcpListingRefused(message, { cause: error })
      : new AgentSessionAcquisitionRefusal(message, 'providerStartFailed', 'managed')
  }
}

export async function resolveLegacyHostAccountProxyPatch(
  accountId: string,
  env: Readonly<Record<string, string>>,
  envToDelete: readonly string[],
  purpose: 'chat' | 'listing'
): Promise<Pick<AcpPreparedLogin, 'envPatch' | 'envToDeletePatch'> | null> {
  if (!(await credentialFileExists(getAntigravityAccountVaultPath()))) {
    return null
  }
  const service = await getAntigravityAccountService({ runtime: 'host' })
  const launchCred = await service.readAccountLaunchCredential(accountId)
  if (!launchCred?.proxy) {
    return null
  }
  return proxyPatchForAccount(env, envToDelete, launchCred.proxy, purpose)
}

function antigravityIsolatedProfileAccountBinding(
  home: AgentSessionAccountHome
): AcpAccountBinding {
  const profileDir = requireLegacyAgentSessionAccountHome(home).path
  return {
    pin: { accountHomeVariable: 'GEMINI_HOME' },
    resolve: async () => home,
    environment: (requestedHome, env) => {
      if (!isAntigravityIsolatedProfileHome(requestedHome)) {
        throw new Error('this chat runs on an isolated Antigravity account profile')
      }
      return { ...env, GEMINI_HOME: profileDir }
    },
    prepare: async (env, config, assertCurrent, purpose = 'chat', envToDelete) => {
      const auth = resolveAntigravityChatAuthConfig(config)
      if (savedChatAuthOverridesAgyHost(config)) {
        return prepareAntigravityOverrideAuth(env, config, purpose)
      }
      if (!(await credentialFileExists(getAntigravityAccountVaultPath()))) {
        const message =
          'The Antigravity account pinned to this session is no longer saved. Pick another account or follow the host account in Settings.'
        throw purpose === 'listing'
          ? new AcpListingRefused(message)
          : new AgentSessionAcquisitionRefusal(message, 'notSignedIn', 'managed')
      }
      const service = await getAntigravityAccountService({ runtime: 'host' })
      let accountId = antigravityAccountIdFromIsolatedHome(home)
      if (!accountId) {
        const vault = await service.readVaultAccounts()
        accountId = antigravityAccountIdFromIsolatedHome(home, vault.accounts)
      }
      const launchCred = accountId ? await service.readAccountLaunchCredential(accountId) : null
      if (!launchCred) {
        const message =
          'The Antigravity account pinned to this session is no longer saved. Pick another account or follow the host account in Settings.'
        throw purpose === 'listing'
          ? new AcpListingRefused(message)
          : new AgentSessionAcquisitionRefusal(message, 'notSignedIn', 'managed')
      }
      const proxyPatch = proxyPatchForAccount(env, envToDelete ?? [], launchCred.proxy, purpose)
      await hydrateAntigravityIsolatedProfile({
        profileDir,
        account: launchCred.account,
        auth,
        env,
        role: 'chat',
        assertCurrent,
        syncRefreshedCredential: (id, contents) =>
          service.syncRefreshedAccountCredential(id, contents).then(() => undefined)
      })
      const fileStorageEnv = antigravityIsolatedFileStorageEnv(profileDir)
      const envPatch: Record<string, string> = {
        ...fileStorageEnv,
        ...proxyPatch?.envPatch
      }
      return {
        key: launchCred.account.id,
        target: launchCred.account.id,
        envPatch,
        ...(proxyPatch?.envToDeletePatch?.length
          ? { envToDeletePatch: proxyPatch.envToDeletePatch }
          : {})
      }
    }
  }
}

/** Isolated per-account spec: `--gemini-dir <profileDir> --app-data-dir antigravity-acp` + file-token env. */
export function buildAgyIsolatedProfileSpec(
  baseSpec: AcpLaunchSpec & { launchAccount: NonNullable<AcpLaunchSpec['launchAccount']> },
  home: AgentSessionAccountHome
): AcpLaunchSpec | null {
  if (!isAntigravityIsolatedProfileHome(home)) {
    return null
  }
  const profileDir = requireLegacyAgentSessionAccountHome(home).path
  return {
    ...baseSpec,
    args: (options) => [
      ...baseSpec.args(options),
      '--gemini-dir',
      profileDir,
      '--app-data-dir',
      ANTIGRAVITY_ACP_HOME
    ],
    env: {
      ...baseSpec.env,
      ...antigravityIsolatedFileStorageEnv(profileDir)
    },
    scrubEnvironment: (env, inherited, auth) => scrubAgyOrcaHomeEnvironment(env, inherited, auth),
    modelDiscovery: agySessionModelDiscovery(profileDir),
    account: antigravityIsolatedProfileAccountBinding(home),
    launchAccount: {
      ...baseSpec.launchAccount,
      launchedId: (launch, accountKey) =>
        antigravityBillingAccountId(launch.antigravityChatAuth, accountKey, false)
    }
  }
}

export async function selectAntigravityHostAccountHome(
  input: Parameters<NonNullable<AcpLaunchSpec['hostBackend']>['select']>[0]
): Promise<AgentSessionAccountHome> {
  if (!savedChatAuthUsesAgyLogin(input.settings.antigravityChatAuth)) {
    return antigravityAgyOrcaAccountHome(input.stateDirectory)
  }
  if (input.pinnedAntigravityAccountId) {
    return antigravityIsolatedProfileAccountHome(
      input.stateDirectory,
      input.pinnedAntigravityAccountId
    )
  }
  if (await credentialFileExists(getAntigravityAccountVaultPath())) {
    try {
      const service = await getAntigravityAccountService({ runtime: 'host' })
      const { selectedAccountId } = await service.readSelection()
      if (selectedAccountId) {
        return antigravityIsolatedProfileAccountHome(input.stateDirectory, selectedAccountId)
      }
    } catch {
      // Unreadable vault falls through to host default below; prepare surfaces any launch error.
    }
  }
  return antigravityChatRunsOnAgyHome(input.settings.antigravityChatAuth)
    ? antigravityHostAccountHome(input.homePath)
    : antigravityAgyOrcaAccountHome(input.stateDirectory)
}
