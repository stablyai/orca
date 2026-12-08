import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_WAKATIME_API_URL,
  getDefaultWakaTimeSettings,
  normalizeWakaTimeSettings
} from '../../shared/wakatime/wakatime-types'
import { WakaTimeSettingsSchema } from '../../shared/rpc-contract/wakatime/wakatime-params'
import { projectHostWakaTimeSettings } from '../runtime/client/settings/runtime-client-settings-shape'
import {
  buildWakaTimeBaseCliArgs,
  buildWakaTimeHeartbeatArgs,
  serializeExtraHeartbeats
} from './wakatime-cli-codec'
import {
  isValidWakaTimeApiKey,
  normalizeWakaTimeApiUrl,
  parseIniConfig,
  readIniSettingWithImports,
  upsertIniSetting
} from './wakatime-config-file'

const SAMPLE_UUID = '12345678-1234-4123-8123-123456789abc'
const SAMPLE_WAKA_KEY = ['waka', SAMPLE_UUID].join('_')

describe('wakatime-config-file', () => {
  it('normalizes API URLs by stripping heartbeat suffixes and trailing slashes', () => {
    expect(normalizeWakaTimeApiUrl('')).toBe('https://api.wakatime.com/api/v1')
    expect(
      normalizeWakaTimeApiUrl('https://api.wakatime.com/api/v1/users/current/heartbeats.bulk')
    ).toBe('https://api.wakatime.com/api/v1')
    expect(normalizeWakaTimeApiUrl('https://wakapi.example.com/api/heartbeat/')).toBe(
      'https://wakapi.example.com/api'
    )
  })

  it('validates WakaTime UUID keys strictly and allows custom tokens on self-hosted URLs', () => {
    expect(isValidWakaTimeApiKey(SAMPLE_WAKA_KEY)).toBe(true)
    expect(isValidWakaTimeApiKey(SAMPLE_UUID)).toBe(true)
    expect(isValidWakaTimeApiKey('not-a-uuid')).toBe(false)
    expect(isValidWakaTimeApiKey('my-wakapi-custom-token', 'https://wakapi.example.com/api')).toBe(
      true
    )
  })

  it('round-trips INI settings while preserving existing sections and keys', () => {
    let content = ''
    content = upsertIniSetting(content, 'settings', 'api_key', SAMPLE_WAKA_KEY)
    content = upsertIniSetting(content, 'settings', 'debug', 'true')
    content = upsertIniSetting(content, 'internal', 'cli_version', 'v1.100.0')
    content = upsertIniSetting(content, 'settings', 'debug', 'false')

    const parsed = parseIniConfig(content)
    expect(parsed.settings.api_key).toBe(SAMPLE_WAKA_KEY)
    expect(parsed.settings.debug).toBe('false')
    expect(parsed.internal.cli_version).toBe('v1.100.0')
  })

  it('unquotes scalar INI values while preserving separate quoted command tokens', () => {
    const parsed = parseIniConfig(
      '[settings]\napi_url = "https://wakapi.example/api/v1"\napi_key_vault_cmd = "/opt/My Vault/cli" "read secret"\n'
    )
    expect(parsed.settings.api_url).toBe('https://wakapi.example/api/v1')
    expect(parsed.settings.api_key_vault_cmd).toBe('"/opt/My Vault/cli" "read secret"')
  })

  it('applies import_cfg overrides before main-file values without looping on cycles', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-waka-cfg-'))
    try {
      const mainCfg = join(dir, '.wakatime.cfg')
      const importedCfg = join(dir, 'imported.cfg')
      const overriddenKey = ['waka', '87654321-4321-4321-8321-cba987654321'].join('_')
      await writeFile(
        mainCfg,
        `[settings]\napi_key = ${SAMPLE_WAKA_KEY}\napi_url = https://main.example/api\nimport_cfg = ./imported.cfg\n`,
        'utf8'
      )
      await writeFile(
        importedCfg,
        `[settings]\napi_key = ${overriddenKey}\nimport_cfg = ./.wakatime.cfg\n`,
        'utf8'
      )
      expect(await readIniSettingWithImports(mainCfg, 'settings', 'api_key')).toBe(overriddenKey)
      expect(await readIniSettingWithImports(mainCfg, 'settings', 'api_url')).toBe(
        'https://main.example/api'
      )
      expect(await readIniSettingWithImports(mainCfg, 'settings', 'missing_key')).toBeNull()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('forwards env API key, explicit default api_url, and --sync-ai-disabled to wakatime-cli', () => {
    const baseArgs = buildWakaTimeBaseCliArgs({
      pluginUserAgent: 'orca/1.0 orca-wakatime/1.0',
      apiKey: SAMPLE_WAKA_KEY,
      apiKeySource: 'env',
      apiUrl: DEFAULT_WAKATIME_API_URL
    })
    expect(baseArgs).toContain('--key')
    expect(baseArgs).toContain(SAMPLE_WAKA_KEY)
    expect(baseArgs).toContain('--api-url')
    expect(baseArgs).toContain(DEFAULT_WAKATIME_API_URL)

    const disabledArgs = buildWakaTimeHeartbeatArgs(
      baseArgs,
      { entity: '/tmp/a.ts', entityType: 'file', category: 'coding', source: 'editor' },
      false,
      { syncAiHeartbeats: false }
    )
    expect(disabledArgs).toContain('--sync-ai-disabled')

    const enabledArgs = buildWakaTimeHeartbeatArgs(
      baseArgs,
      { entity: '/tmp/a.ts', entityType: 'file', category: 'coding', source: 'editor' },
      false,
      { syncAiHeartbeats: true }
    )
    expect(enabledArgs).not.toContain('--sync-ai-disabled')
  })

  it('uses --project when explicitProject is set on local events and --alternate-project otherwise', () => {
    const baseArgs = ['--plugin', 'orca/1.0']
    const explicitEvent = {
      entity: 'Orca (Client)',
      entityType: 'app' as const,
      category: 'coding' as const,
      source: 'relay' as const,
      project: 'Client',
      projectFolder: '/repos/api',
      explicitProject: true,
      isRemote: false
    }
    const implicitEvent = { ...explicitEvent, explicitProject: false }

    const explicitArgs = buildWakaTimeHeartbeatArgs(baseArgs, explicitEvent, false)
    expect(explicitArgs).toContain('--project')
    expect(explicitArgs).not.toContain('--alternate-project')

    const implicitArgs = buildWakaTimeHeartbeatArgs(baseArgs, implicitEvent, false)
    expect(implicitArgs).toContain('--alternate-project')
    expect(implicitArgs).not.toContain('--project')

    const extras = JSON.parse(serializeExtraHeartbeats([explicitEvent, implicitEvent])) as {
      project?: string
      alternate_project?: string
    }[]
    expect(extras[0].project).toBe('Client')
    expect(extras[0].alternate_project).toBeUndefined()
    expect(extras[1].alternate_project).toBe('Client')
    expect(extras[1].project).toBeUndefined()
  })

  it('clamps minute-only relay fallbacks and keeps host projection aligned with service normalization', () => {
    const legacyMinutes = {
      ...getDefaultWakaTimeSettings(),
      enabled: true,
      relayIntervalMinutes: 2
    }
    delete (legacyMinutes as Partial<typeof legacyMinutes>).relayIntervalSeconds
    delete (legacyMinutes as Partial<typeof legacyMinutes>).relayIntervalMaxSeconds

    const normalized = normalizeWakaTimeSettings(legacyMinutes)
    expect(normalized.relayIntervalSeconds).toBe(120)
    expect(projectHostWakaTimeSettings(legacyMinutes).relayIntervalSeconds).toBe(120)
    expect(WakaTimeSettingsSchema.parse(legacyMinutes).relayIntervalSeconds).toBe(120)

    const outOfRange = normalizeWakaTimeSettings({ relayIntervalMinutes: 31 })
    expect(outOfRange.relayIntervalSeconds).toBe(1800)
    expect(outOfRange.relayIntervalMaxSeconds).toBe(1800)
    expect(projectHostWakaTimeSettings({ enabled: true, relayIntervalMinutes: 31 })).toMatchObject({
      enabled: true,
      relayIntervalSeconds: 1800,
      relayIntervalMaxSeconds: 1800
    })
  })
})
