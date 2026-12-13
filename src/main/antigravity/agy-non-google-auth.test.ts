import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as localRegularFileRead from '../filesystem/local-file-io/local-regular-file-read'
import {
  agyAdminSettingsPath,
  agyAdminSettingsUsesGateway,
  agyAuthEnvironmentFingerprint,
  agyAuthProbeConfigFingerprint,
  agyHomeCanAuthWithoutGoogleLogin,
  agyHomeMayUseFileGateway,
  agyHomeUsesGateway,
  agySettingsUseNonGoogleAuth,
  agyUserConfigUsesGateway
} from './agy-non-google-auth'

const dirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-agy-non-google-'))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('agySettingsUseNonGoogleAuth', () => {
  it('detects custom modelProvider and non-Google auth types while ignoring default personal Google settings', async () => {
    const home = await makeTempDir()
    expect(await agySettingsUseNonGoogleAuth(home)).toBe(false)

    const settingsPath = join(home, '.gemini', 'antigravity-cli', 'settings.json')
    await mkdir(join(home, '.gemini', 'antigravity-cli'), { recursive: true })

    await writeFile(settingsPath, JSON.stringify({ toolPermission: 'always-proceed' }))
    expect(await agySettingsUseNonGoogleAuth(home)).toBe(false)

    await writeFile(settingsPath, JSON.stringify({ auth: { type: 'oauth-personal' } }))
    expect(await agySettingsUseNonGoogleAuth(home)).toBe(false)

    await writeFile(settingsPath, JSON.stringify({ auth: { type: 'oauth-business' } }))
    expect(await agySettingsUseNonGoogleAuth(home)).toBe(false)

    // UTF-8 BOM + custom Gemini provider (used with GOOGLE_GEMINI_BASE_URL third-party gateways).
    await writeFile(settingsPath, `\uFEFF${JSON.stringify({ modelProvider: 'gemini' })}`)
    expect(await agySettingsUseNonGoogleAuth(home)).toBe(true)

    await writeFile(settingsPath, JSON.stringify({ auth: { type: 'gemini-api-key' } }))
    expect(await agySettingsUseNonGoogleAuth(home)).toBe(true)

    await writeFile(settingsPath, JSON.stringify({ auth: { type: 'gateway' } }))
    expect(await agySettingsUseNonGoogleAuth(home)).toBe(true)
  })
})

describe('agyUserConfigUsesGateway and agyAdminSettingsUsesGateway', () => {
  it('resolves platform MDM admin_settings.json paths', () => {
    expect(agyAdminSettingsPath({}, 'darwin')).toBe(
      '/Library/Application Support/Antigravity/admin_settings.json'
    )
    expect(agyAdminSettingsPath({}, 'linux')).toBe('/etc/antigravity/admin_settings.json')
    expect(agyAdminSettingsPath({ ProgramData: 'D:\\ProgramData' }, 'win32')).toBe(
      'D:\\ProgramData\\Antigravity\\admin_settings.json'
    )
    expect(agyAdminSettingsPath({}, 'win32')).toBe(
      'C:\\ProgramData\\Antigravity\\admin_settings.json'
    )
  })

  it('detects ~/.gemini/config/config.json and admin_settings.json gateways and respects enabled: false', async () => {
    const dir = await makeTempDir()
    const userConfig = join(dir, '.gemini', 'config', 'config.json')
    expect(await agyUserConfigUsesGateway(dir)).toBe(false)

    await mkdir(join(dir, '.gemini', 'config'), { recursive: true })
    await writeFile(userConfig, JSON.stringify({ gateway: { url: 'http://127.0.0.1:4000' } }))
    expect(await agyUserConfigUsesGateway(dir)).toBe(true)

    // Go encoding/json matches field names case-insensitively (e.g. Gateway.URL).
    await writeFile(userConfig, JSON.stringify({ Gateway: { URL: 'http://127.0.0.1:4000' } }))
    expect(await agyUserConfigUsesGateway(dir)).toBe(true)

    await writeFile(
      userConfig,
      JSON.stringify({ gateway: { enabled: false, url: 'http://127.0.0.1:4000' } })
    )
    expect(await agyUserConfigUsesGateway(dir)).toBe(false)

    const adminFile = join(dir, 'admin_settings.json')
    expect(await agyAdminSettingsUsesGateway({}, 'linux', adminFile)).toBe(false)
    await writeFile(adminFile, JSON.stringify({ gateway: { baseUrl: 'https://gw.corp.example' } }))
    expect(await agyAdminSettingsUsesGateway({}, 'linux', adminFile)).toBe(true)
    await writeFile(
      adminFile,
      JSON.stringify({ gateway: { enabled: false, url: 'https://gw.corp.example' } })
    )
    expect(await agyAdminSettingsUsesGateway({}, 'linux', adminFile)).toBe(false)
  })
})

describe('agyHomeCanAuthWithoutGoogleLogin', () => {
  it('recognizes gateway env, ADC env, user config.json, user settings.json, and MDM policy precedence', async () => {
    const dir = await makeTempDir()
    const missingAdmin = join(dir, 'missing-admin.json')
    expect(
      await agyHomeCanAuthWithoutGoogleLogin(dir, {}, { adminSettingsPath: missingAdmin })
    ).toBe(false)
    expect(
      await agyHomeCanAuthWithoutGoogleLogin(
        dir,
        { AGY_LLM_GATEWAY_URL: 'https://gw.example' },
        { adminSettingsPath: missingAdmin }
      )
    ).toBe(true)
    expect(
      await agyHomeCanAuthWithoutGoogleLogin(
        dir,
        { AGY_ADC_AUTH: '1' },
        { adminSettingsPath: missingAdmin }
      )
    ).toBe(true)
    expect(
      await agyHomeCanAuthWithoutGoogleLogin(
        dir,
        { AGY_ADC_AUTH: 'false' },
        { adminSettingsPath: missingAdmin }
      )
    ).toBe(false)

    await mkdir(join(dir, '.gemini', 'config'), { recursive: true })
    await writeFile(
      join(dir, '.gemini', 'config', 'config.json'),
      JSON.stringify({ gateway: { url: 'http://127.0.0.1:4000' } })
    )
    expect(
      await agyHomeCanAuthWithoutGoogleLogin(dir, {}, { adminSettingsPath: missingAdmin })
    ).toBe(true)

    // Enterprise admin_settings.json with gateway.enabled: false overrides user config.json.
    const adminFile = join(dir, 'admin_settings.json')
    await writeFile(
      adminFile,
      JSON.stringify({ gateway: { enabled: false, url: 'https://gw.corp.example' } })
    )
    expect(await agyHomeCanAuthWithoutGoogleLogin(dir, {}, { adminSettingsPath: adminFile })).toBe(
      false
    )

    // Split precedence: admin enabled: true overrides user enabled: false while keeping user URL.
    await writeFile(
      join(dir, '.gemini', 'config', 'config.json'),
      JSON.stringify({ gateway: { enabled: false, url: 'http://127.0.0.1:4000' } })
    )
    await writeFile(adminFile, JSON.stringify({ gateway: { enabled: true } }))
    expect(await agyHomeCanAuthWithoutGoogleLogin(dir, {}, { adminSettingsPath: adminFile })).toBe(
      true
    )

    // Naming home omits user config.json: admin URL with user enabled: false must still decline naming.
    await writeFile(adminFile, JSON.stringify({ gateway: { url: 'https://gw.corp.example' } }))
    await writeFile(
      join(dir, '.gemini', 'config', 'config.json'),
      JSON.stringify({ gateway: { enabled: false } })
    )
    expect(await agyHomeCanAuthWithoutGoogleLogin(dir, {}, { adminSettingsPath: adminFile })).toBe(
      false
    )
    expect(await agyHomeMayUseFileGateway(dir, {}, { adminSettingsPath: adminFile })).toBe(true)
  })

  it('caches unchanged malformed JSON under stat identity until edited', async () => {
    const dir = await makeTempDir()
    const missingAdmin = join(dir, 'missing-admin.json')
    await mkdir(join(dir, '.gemini', 'config'), { recursive: true })
    const configPath = join(dir, '.gemini', 'config', 'config.json')
    await writeFile(configPath, '{ invalid json')

    const openSpy = vi.spyOn(localRegularFileRead, 'openLocalRegularFile')
    for (let i = 0; i < 10; i += 1) {
      expect(
        await agyHomeCanAuthWithoutGoogleLogin(dir, {}, { adminSettingsPath: missingAdmin })
      ).toBe(false)
    }
    expect(openSpy).toHaveBeenCalledTimes(1)

    await writeFile(configPath, JSON.stringify({ gateway: { url: 'http://127.0.0.1:4000' } }))
    expect(
      await agyHomeCanAuthWithoutGoogleLogin(dir, {}, { adminSettingsPath: missingAdmin })
    ).toBe(true)
    expect(openSpy).toHaveBeenCalledTimes(2)
  })

  it('deduplicates concurrent reads and reuses cached parses while file identities match', async () => {
    const dir = await makeTempDir()
    const missingAdmin = join(dir, 'missing-admin.json')
    await mkdir(join(dir, '.gemini', 'antigravity-cli'), { recursive: true })
    await mkdir(join(dir, '.gemini', 'config'), { recursive: true })
    const settingsPath = join(dir, '.gemini', 'antigravity-cli', 'settings.json')
    const configPath = join(dir, '.gemini', 'config', 'config.json')
    await writeFile(settingsPath, JSON.stringify({ toolPermission: 'always-proceed' }))
    await writeFile(configPath, JSON.stringify({ gateway: { url: 'http://127.0.0.1:4000' } }))

    const openSpy = vi.spyOn(localRegularFileRead, 'openLocalRegularFile')
    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        agyHomeCanAuthWithoutGoogleLogin(dir, {}, { adminSettingsPath: missingAdmin })
      )
    )
    expect(results.every(Boolean)).toBe(true)
    // Only 1 open per existing file (settings.json + config.json) across 20 concurrent calls.
    expect(openSpy).toHaveBeenCalledTimes(2)

    // Subsequent call with unchanged files performs zero additional file opens.
    expect(
      await agyHomeCanAuthWithoutGoogleLogin(dir, {}, { adminSettingsPath: missingAdmin })
    ).toBe(true)
    expect(openSpy).toHaveBeenCalledTimes(2)

    // Editing config.json invalidates its cached parse immediately.
    await writeFile(
      configPath,
      JSON.stringify({ gateway: { enabled: false, url: 'http://127.0.0.1:4000' } })
    )
    expect(
      await agyHomeCanAuthWithoutGoogleLogin(dir, {}, { adminSettingsPath: missingAdmin })
    ).toBe(false)
    expect(openSpy).toHaveBeenCalledTimes(3)
  })
})

describe('agyAuthEnvironmentFingerprint and agyAuthProbeConfigFingerprint', () => {
  it('changes without exposing raw secrets when auth env or config files change', async () => {
    const dir = await makeTempDir()
    const missingAdmin = join(dir, 'missing-admin.json')
    const rawSecret = 'super-secret-gateway-key-12345'
    const base = agyAuthEnvironmentFingerprint({})
    const withKey = agyAuthEnvironmentFingerprint({ GEMINI_API_KEY: rawSecret })
    const withGatewayKey = agyAuthEnvironmentFingerprint({ AGY_LLM_GATEWAY_API_KEY: rawSecret })
    const withAdcCreds = agyAuthEnvironmentFingerprint({
      GOOGLE_APPLICATION_CREDENTIALS: '/tmp/adc.json'
    })
    expect(withKey).not.toBe(base)
    expect(withGatewayKey).not.toBe(base)
    expect(withAdcCreds).not.toBe(base)
    expect(withKey).not.toContain(rawSecret)
    expect(withGatewayKey).not.toContain(rawSecret)

    const beforeFile = await agyAuthProbeConfigFingerprint(
      dir,
      {},
      { adminSettingsPath: missingAdmin }
    )
    await mkdir(join(dir, '.gemini', 'antigravity-cli'), { recursive: true })
    await writeFile(
      join(dir, '.gemini', 'antigravity-cli', 'settings.json'),
      JSON.stringify({ auth: { type: 'gateway' } })
    )
    const afterInvalidAuth = await agyAuthProbeConfigFingerprint(
      dir,
      {},
      { adminSettingsPath: missingAdmin }
    )
    expect(afterInvalidAuth).not.toBe(beforeFile)

    await writeFile(
      join(dir, '.gemini', 'antigravity-cli', 'settings.json'),
      JSON.stringify({ modelProvider: 'gemini' })
    )
    const afterModelProvider = await agyAuthProbeConfigFingerprint(
      dir,
      {},
      { adminSettingsPath: missingAdmin }
    )
    expect(afterModelProvider).not.toBe(afterInvalidAuth)
  })
})

describe('agyHomeUsesGateway', () => {
  it('requires actual gateway routing evidence instead of direct Gemini API key settings or ADC', async () => {
    const dir = await makeTempDir()
    const missingAdmin = join(dir, 'missing-admin.json')
    expect(
      await agyHomeUsesGateway(dir, { AGY_ADC_AUTH: '1' }, { adminSettingsPath: missingAdmin })
    ).toBe(false)

    // Direct modelProvider without GOOGLE_GEMINI_BASE_URL still talks to Google, not a gateway.
    await mkdir(join(dir, '.gemini', 'antigravity-cli'), { recursive: true })
    await writeFile(
      join(dir, '.gemini', 'antigravity-cli', 'settings.json'),
      JSON.stringify({ modelProvider: 'gemini' })
    )
    expect(
      await agyHomeUsesGateway(
        dir,
        { GEMINI_API_KEY: 'direct' },
        { adminSettingsPath: missingAdmin }
      )
    ).toBe(false)
    expect(
      await agyHomeUsesGateway(
        dir,
        { GEMINI_API_KEY: 'gw', GOOGLE_GEMINI_BASE_URL: 'http://127.0.0.1:3425' },
        { adminSettingsPath: missingAdmin }
      )
    ).toBe(true)

    expect(
      await agyHomeUsesGateway(
        dir,
        { AGY_LLM_GATEWAY_URL: 'http://127.0.0.1:3425' },
        { adminSettingsPath: missingAdmin }
      )
    ).toBe(true)

    await mkdir(join(dir, '.gemini', 'config'), { recursive: true })
    await writeFile(
      join(dir, '.gemini', 'config', 'config.json'),
      JSON.stringify({ gateway: { url: 'http://127.0.0.1:3425' } })
    )
    expect(await agyHomeUsesGateway(dir, {}, { adminSettingsPath: missingAdmin })).toBe(true)
  })
})
