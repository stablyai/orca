import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  agyAuthEnvironmentFingerprint,
  agyAuthProbeConfigFingerprint,
  agyHomeCanAuthWithoutGoogleLogin,
  agyHomeMayUseFileGateway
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
