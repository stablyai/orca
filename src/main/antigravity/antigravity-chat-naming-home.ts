// Chat naming on agy runs each time on a home of its own, never agy's ~/.gemini or Orca's chat home,
// so its session lands in no history anyone reads; Orca removes the home once agy exits.

import { stat } from 'node:fs/promises'
import type { AcpLaunchSpec, AcpTextTaskHome } from '../acp/launch/acp-launch-contract'
import type { AgentSessionAccountHome } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { resolveAntigravityChatAuthConfig } from '../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import { agyCredentialPresence } from './agy-credential-presence'
import { antigravityKeyringFallbackMarker } from './native-credential-backend'
import { agySignsInWithPersonalGoogle, isAntigravityHostAccountHome } from './antigravity-host-acp'
import { agyHomeMayUseFileGateway } from './agy-non-google-auth'
import {
  agyOrcaHomeArgs,
  antigravityAgyNamingAccount,
  antigravityOrcaHomeFolder
} from './antigravity-agy-orca-home'
import {
  isAgySignInSelector,
  scrubAgyOrcaHomeEnvironment
} from './antigravity-agy-orca-home-environment'
import { antigravityUserHome } from './antigravity-chat-user-skills'
import { credentialFileExists } from '../credentials/credential-file-io'
import { applyAntigravityAccountProxyEnv } from './antigravity-account-proxy-env'
import {
  antigravityAccountIdFromIsolatedHome,
  antigravityIsolatedFileStorageEnv,
  hydrateAntigravityIsolatedProfile,
  isAntigravityIsolatedProfileHome
} from './antigravity-isolated-profile'
import { getAntigravityAccountService, getAntigravityAccountVaultPath } from './native-account-host'
import type { AcpAccountBinding } from '../acp/launch/acp-account-binding'

function isolatedNamingAccount(
  chatHome: AgentSessionAccountHome,
  folder: string
): AcpAccountBinding {
  return {
    pin: { accountHomeVariable: 'GEMINI_HOME' },
    resolve: async () => ({ variable: 'GEMINI_HOME', path: folder }),
    environment: (_home, env) => ({ ...env, ...antigravityIsolatedFileStorageEnv(folder) }),
    prepare: async (env, config, assertCurrent, _purpose, envToDelete) => {
      if (!(await credentialFileExists(getAntigravityAccountVaultPath()))) {
        throw new Error('Antigravity account vault is not available for naming.')
      }
      const service = await getAntigravityAccountService({ runtime: 'host' })
      let accountId = antigravityAccountIdFromIsolatedHome(chatHome)
      if (!accountId) {
        const vault = await service.readVaultAccounts()
        accountId = antigravityAccountIdFromIsolatedHome(chatHome, vault.accounts)
      }
      const launchCred = accountId ? await service.readAccountLaunchCredential(accountId) : null
      if (!launchCred) {
        throw new Error('Antigravity account is no longer saved.')
      }
      // Enforce Fail-Closed proxy before hydrating or launching the ephemeral naming process.
      const proxied = applyAntigravityAccountProxyEnv(
        env,
        envToDelete ?? [],
        launchCred.proxy,
        process.platform
      )
      await hydrateAntigravityIsolatedProfile({
        profileDir: folder,
        account: launchCred.account,
        auth: resolveAntigravityChatAuthConfig(config),
        env,
        role: 'naming',
        assertCurrent
      })
      const envPatch: Record<string, string> = {
        ...antigravityIsolatedFileStorageEnv(folder)
      }
      if (launchCred.proxy) {
        for (const key of [
          'HTTP_PROXY',
          'http_proxy',
          'HTTPS_PROXY',
          'https_proxy',
          'ALL_PROXY',
          'all_proxy',
          'NO_PROXY',
          'no_proxy'
        ]) {
          if (proxied.env[key] !== undefined) {
            envPatch[key] = proxied.env[key]!
          }
        }
      }
      const deletedKeys = Object.keys(env).filter((key) => !(key in proxied.env))
      const envToDeletePatch = [...new Set([...deletedKeys, ...proxied.envToDelete])].filter(
        (key) => !(key in envPatch)
      )
      return {
        key: launchCred.account.id,
        target: launchCred.account.id,
        envPatch,
        ...(envToDeletePatch.length > 0 ? { envToDeletePatch } : {})
      }
    }
  }
}

/** A naming run for a chat on agy's own home, an isolated profile home, or one Orca owns. */
export function antigravityChatNamingHome(
  orcaHomeSpec: AcpLaunchSpec,
  chatHome: AgentSessionAccountHome,
  folder: string
): AcpTextTaskHome | null {
  const onAgyHome = isAntigravityHostAccountHome(chatHome)
  const onIsolatedHome = isAntigravityIsolatedProfileHome(chatHome)
  if (!onAgyHome && !onIsolatedHome && !antigravityOrcaHomeFolder(chatHome)) {
    return null
  }
  const home = { variable: 'GEMINI_HOME', path: folder }
  if (onIsolatedHome) {
    return {
      home,
      spec: {
        ...orcaHomeSpec,
        env: { ...orcaHomeSpec.env, ...antigravityIsolatedFileStorageEnv(folder) },
        scrubEnvironment: scrubAgyOrcaHomeEnvironment,
        sharedServer: undefined,
        sharedToolProcess: undefined,
        account: isolatedNamingAccount(chatHome, folder),
        args: (options) => [...orcaHomeSpec.args(options), ...agyOrcaHomeArgs(home)]
      },
      admits: async () => credentialFileExists(getAntigravityAccountVaultPath())
    }
  }
  return {
    home,
    spec: {
      ...orcaHomeSpec,
      scrubEnvironment: scrubAgyOrcaHomeEnvironment,
      sharedServer: undefined,
      sharedToolProcess: undefined,
      account: antigravityAgyNamingAccount(folder),
      args: (options) => [...orcaHomeSpec.args(options), ...agyOrcaHomeArgs(home)]
    },
    admits: (launch) => admitsAntigravityNaming(onAgyHome, launch)
  }
}

const exists = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false
  )

/** Naming never asks for a keyring unlock, and runs only where its home signs in as the chat. */
export async function admitsAntigravityNaming(
  chatOnAgyHome: boolean,
  launch: Parameters<AcpTextTaskHome['admits']>[0]
): Promise<boolean> {
  const user = antigravityUserHome(launch.env)
  const { method } = resolveAntigravityChatAuthConfig(launch.antigravityChatAuth)
  // Personal chats follow agy's own settings/gateway on both homes; naming runs must not fall back to Google.
  if (
    (chatOnAgyHome &&
      method !== 'gemini-api-key' &&
      method !== 'agent-platform' &&
      method !== 'oauth-personal') ||
    (method === 'oauth-personal' &&
      (launch.envToDelete.some((key) => isAgySignInSelector(key)) ||
        !(await agySignsInWithPersonalGoogle(user)) ||
        (await agyHomeMayUseFileGateway(user, launch.env))))
  ) {
    return false
  }
  // After a keyring timeout agy may read either store, and a naming home lacks the note saying so.
  if (await exists(antigravityKeyringFallbackMarker(user))) {
    return false
  }
  const presence = await agyCredentialPresence(user)
  const google = method === 'oauth-personal' || method === 'oauth-business'
  return presence === 'present' || (presence === 'absent' && !google)
}
