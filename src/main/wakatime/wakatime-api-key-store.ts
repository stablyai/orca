import { runProcess } from '@orca/process-host'
import { createEncryptedApiKeyFileStore } from '../credentials/encrypted-api-key-file-store'
import type {
  WakaTimeApiKeySource,
  WakaTimeOAuthTokenSource
} from '../../shared/wakatime/wakatime-types'
import {
  normalizeWakaTimeApiUrl,
  readIniSettingWithImports,
  resolveWakaTimeConfigPath
} from './wakatime-config-file'

export type ResolvedWakaTimeCredentials = {
  apiKey: string | null
  apiKeySource: WakaTimeApiKeySource
  oauthToken: string | null
  oauthTokenSource: WakaTimeOAuthTokenSource
  apiUrl: string
  configPath: string
}

const wakatimeApiKeyStore = createEncryptedApiKeyFileStore({
  fileName: 'wakatime-api-key.enc',
  envelopePrefix: 'orca-wakatime-key:v1:',
  providerLabel: 'WakaTime',
  logScope: 'wakatime'
})

const wakatimeOAuthTokenStore = createEncryptedApiKeyFileStore({
  fileName: 'wakatime-oauth-token.enc',
  envelopePrefix: 'orca-wakatime-oauth:v1:',
  providerLabel: 'WakaTime OAuth',
  logScope: 'wakatime'
})

function splitVaultCommand(command: string): { program: string; args: string[] } | null {
  const tokens: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i]
    if (quote) {
      if (ch === quote) {
        quote = null
      } else {
        current += ch
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current)
        current = ''
      }
    } else {
      current += ch
    }
  }
  if (current) {
    tokens.push(current)
  }
  if (tokens.length === 0) {
    return null
  }
  return { program: tokens[0], args: tokens.slice(1) }
}

async function resolveVaultApiKey(vaultCmd: string): Promise<string | null> {
  const parsed = splitVaultCommand(vaultCmd)
  if (!parsed) {
    return null
  }
  try {
    const result = await runProcess({
      program: parsed.program,
      args: parsed.args,
      timeoutMs: 8_000
    })
    if (result.code === 0) {
      const trimmed = result.stdout.trim()
      return trimmed.length > 0 ? trimmed : null
    }
  } catch {
    // Vault command failure falls back cleanly to no key.
  }
  return null
}

export async function saveWakaTimeApiKey(apiKey: string): Promise<void> {
  await wakatimeApiKeyStore.save(apiKey)
}

export async function clearWakaTimeApiKey(): Promise<void> {
  await wakatimeApiKeyStore.clear()
}

export async function saveWakaTimeOAuthToken(token: string): Promise<void> {
  await wakatimeOAuthTokenStore.save(token)
}

export async function clearWakaTimeOAuthToken(): Promise<void> {
  await wakatimeOAuthTokenStore.clear()
}

async function resolveOAuthToken(): Promise<{
  oauthToken: string | null
  oauthTokenSource: WakaTimeOAuthTokenSource
}> {
  try {
    const stored = await wakatimeOAuthTokenStore.read()
    if (stored && stored.trim().length > 0) {
      return { oauthToken: stored.trim(), oauthTokenSource: 'orca' }
    }
  } catch {
    // Ignore unreadable store and fall through to env var.
  }
  const envToken = process.env.WAKATIME_OAUTH_TOKEN?.trim()
  if (envToken) {
    return { oauthToken: envToken, oauthTokenSource: 'env' }
  }
  return { oauthToken: null, oauthTokenSource: 'none' }
}

export async function resolveWakaTimeCredentials(
  settingsApiUrl: string | undefined
): Promise<ResolvedWakaTimeCredentials> {
  const cfgPath = await resolveWakaTimeConfigPath()

  const cfgApiUrl = await readIniSettingWithImports(cfgPath, 'settings', 'api_url')
  const apiUrl = normalizeWakaTimeApiUrl(
    settingsApiUrl?.trim() || process.env.WAKATIME_API_URL?.trim() || cfgApiUrl
  )
  const oauth = await resolveOAuthToken()

  try {
    const storedKey = await wakatimeApiKeyStore.read()
    if (storedKey && storedKey.trim().length > 0) {
      return {
        apiKey: storedKey.trim(),
        apiKeySource: 'orca',
        ...oauth,
        apiUrl,
        configPath: cfgPath
      }
    }
  } catch {
    // Ignore unreadable encrypted store and fall through to env / ~/.wakatime.cfg.
  }

  const envKey = process.env.WAKATIME_API_KEY?.trim()
  if (envKey) {
    return { apiKey: envKey, apiKeySource: 'env', ...oauth, apiUrl, configPath: cfgPath }
  }

  const cfgKey = await readIniSettingWithImports(cfgPath, 'settings', 'api_key')
  if (cfgKey) {
    return { apiKey: cfgKey, apiKeySource: 'wakatime-cfg', ...oauth, apiUrl, configPath: cfgPath }
  }

  const vaultCmd = await readIniSettingWithImports(cfgPath, 'settings', 'api_key_vault_cmd')
  if (vaultCmd) {
    const vaultKey = await resolveVaultApiKey(vaultCmd)
    if (vaultKey) {
      return { apiKey: vaultKey, apiKeySource: 'vault', ...oauth, apiUrl, configPath: cfgPath }
    }
  }

  return { apiKey: null, apiKeySource: 'none', ...oauth, apiUrl, configPath: cfgPath }
}
