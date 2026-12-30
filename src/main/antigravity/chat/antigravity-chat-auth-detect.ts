// What credentials the host's Antigravity chat could use, read from files and caches only: no
// gcloud, no agy.

import {
  AGY_HOST_SELECTION,
  privateAntigravityAccountsEnabled
} from '../accounts/agy-account-selection'
import { stat } from 'node:fs/promises'
import type { AntigravityChatAuthConfig } from '#shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import type {
  AntigravityChatApiKeyStatus,
  AntigravityChatAuthDetection
} from '#shared/rpc-contract/accounts/antigravity-accounts-params'
import {
  agentPlatformCredentialsFile,
  resolveAgentPlatformProject
} from './antigravity-agent-platform-project'
import { resolveProviderChildEnv } from '../../provider-process/provider-process-launch'
import { agyCredentialPresence } from '../login/agy-credential-presence'
import { agyHomeUsesGateway } from '../login/agy-non-google-auth'
import { antigravityUserHome } from './antigravity-chat-user-skills'

type DetectSources = {
  /** The saved config; null while it is malformed or being saved. */
  config: () => AntigravityChatAuthConfig | null
  launchEnv: () => Promise<Readonly<Record<string, string>>>
  apiKeyStatus: () => Promise<AntigravityChatApiKeyStatus>
  /** Whether agy keeps a Google login on this host, which both Google methods use. */
  agyLogin?: (homePath: string, env: Readonly<Record<string, string>>) => Promise<boolean>
  /** Whether agy on this host routes through a configured gateway or custom provider. */
  agyGateway?: (homePath: string, env: Readonly<Record<string, string>>) => Promise<boolean>
  /** Already known, never looked up here. */
  agyVersion?: () => string | null
  /** The last answer already found; null before any. Never looked up here. */
  agySignedOut?: () => boolean | null
}

async function isFile(path: string): Promise<boolean> {
  return (await stat(path).catch(() => null))?.isFile() === true
}

export async function detectAntigravityChatAuth(
  sources: DetectSources
): Promise<AntigravityChatAuthDetection> {
  let config: AntigravityChatAuthConfig | null
  try {
    config = sources.config()
  } catch {
    config = null
  }
  const method = config?.method ?? null
  const agyLogin =
    sources.agyLogin ??
    (async (homePath: string, env: Readonly<Record<string, string>>) => {
      if (privateAntigravityAccountsEnabled()) {
        const key = await AGY_HOST_SELECTION.atLaunch().catch(() => null)
        if (key !== '') {
          return key !== null && AGY_HOST_SELECTION.savedLoginPresent(key) === true
        }
      }
      return (
        (await agyCredentialPresence(homePath, {
          env: resolveProviderChildEnv({ env }, process.env)
        })) === 'present'
      )
    })
  const agyGateway = sources.agyGateway ?? agyHomeUsesGateway
  const [env, key] = await Promise.all([sources.launchEnv(), sources.apiKeyStatus()])
  const homePath = antigravityUserHome(env)
  // Enterprise also needs its license's project, which only Settings knows, so only a Google
  // account reads as ready from the login alone.
  const [personal, gatewayAvailable, adcAvailable] = await Promise.all([
    agyLogin(homePath, env),
    agyGateway(homePath, env),
    isFile(agentPlatformCredentialsFile(env))
  ])
  // Only a Google method runs on agy's own login; a key or gcloud chat doesn't need it signed in.
  const google = method === null || method === 'oauth-personal' || method === 'oauth-business'
  const agySignedOut = google ? (sources.agySignedOut?.() ?? null) : null
  // A switch to gcloud keeps a saved project, as the apply does; Enterprise's is its own.
  const saved = config && config.method !== 'oauth-business' ? config : {}
  const project = adcAvailable ? (await resolveAgentPlatformProject(saved, env)).project : null
  return {
    method,
    googleSignIn: { personal, business: false },
    apiKey: {
      available: key.saved || key.inEnvironment,
      source: key.saved ? 'saved' : key.inEnvironment ? 'environment' : null
    },
    adc: { available: adcAvailable, project },
    gateway: { available: gatewayAvailable },
    ...(sources.agyVersion ? { agyVersion: sources.agyVersion() } : {}),
    ...(agySignedOut !== null ? { agySignedOut } : {})
  }
}
