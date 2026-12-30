import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ZcodeRuntimeResolution from './zcode-runtime-resolution'
import type { ResolvedZcodeRuntime } from './zcode-runtime-resolution'

const mocks = vi.hoisted(() => ({
  readZcodePlanApiKey: vi.fn<() => Promise<string | null>>(async () => null),
  readZcodeV2PlanCredential: vi.fn(() => ({ status: 'missing' as const })),
  resolveZcodeRuntime: vi.fn<() => Promise<ResolvedZcodeRuntime>>()
}))

vi.mock('../../zcode-plan-api-key-store', () => ({
  readZcodePlanApiKey: mocks.readZcodePlanApiKey
}))

vi.mock('../../zcode-v2-plan-credentials', () => ({
  localZcodeCredentialHost: () => ({ home: tmpdir(), env: {}, platform: process.platform }),
  readZcodeV2PlanCredential: mocks.readZcodeV2PlanCredential
}))

vi.mock('./zcode-runtime-resolution', async (importOriginal) => {
  const actual = await importOriginal<typeof ZcodeRuntimeResolution>()
  return {
    ...actual,
    resolveZcodeRuntime: mocks.resolveZcodeRuntime
  }
})

import { resolveZcodeAppServer } from './zcode-app-server-launch'

async function writeCatalog(filePath: string, revision = 55): Promise<string> {
  await mkdir(join(filePath, '..'), { recursive: true })
  await writeFile(filePath, JSON.stringify({ revision }), 'utf8')
  return filePath
}

async function touchFile(filePath: string): Promise<string> {
  await mkdir(join(filePath, '..'), { recursive: true })
  await writeFile(filePath, '// stub zcode entry\n', 'utf8')
  return filePath
}

describe('resolveZcodeAppServer paired provider env assembly', () => {
  let root: string
  let home: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-zcode-launch-'))
    home = join(root, 'home')
    await mkdir(home, { recursive: true })
    mocks.readZcodePlanApiKey.mockReset().mockResolvedValue(null)
    mocks.readZcodeV2PlanCredential.mockReset().mockReturnValue({ status: 'missing' })
    mocks.resolveZcodeRuntime.mockReset()
  })

  afterEach(async () => {
    if (root) {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('keeps paired provider config vars after ZCODE_INHERITED_ENV_KEEP filtering and strips unrelated ZCODE_* vars', async () => {
    const entry = await touchFile(join(root, 'resources', 'glm', 'zcode.cjs'))
    const catalog = await writeCatalog(
      join(root, 'resources', 'config', 'provider', 'zcode-builtin.json')
    )
    mocks.resolveZcodeRuntime.mockResolvedValue({
      kind: 'desktop-bundle',
      command: process.execPath,
      prefixArgs: [entry],
      bundlePath: entry
    })

    const resolved = await resolveZcodeAppServer(
      {
        HOME: home,
        ZCODE_SESSION_DB: join(root, 'legacy.sqlite'),
        ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: join(root, 'hijacked.json')
      },
      {}
    )

    expect(resolved.env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE).toBe(catalog)
    expect(resolved.env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE).toBe(
      join(home, '.zcode', 'v2', 'provider_config.json')
    )
    expect(resolved.env.ZCODE_SESSION_DB).toBeUndefined()
    expect(resolved.envToDelete).toContain('ZCODE_SESSION_DB')
    expect(resolved.envToDelete).not.toContain('ZCODE_BUILTIN_PROVIDER_CONFIG_FILE')
    expect(resolved.envToDelete).not.toContain('ZCODE_PERSONAL_PROVIDER_CONFIG_FILE')
  })

  it('preserves user agentDefaultEnv.zcode explicit builtin config and auto-fills personal config', async () => {
    const explicitCatalog = await writeCatalog(join(root, 'explicit', 'zcode-builtin.json'))
    const entry = await touchFile(join(root, 'isolated', 'zcode.cjs'))
    mocks.resolveZcodeRuntime.mockResolvedValue({
      kind: 'standalone-cli',
      command: process.execPath,
      prefixArgs: [entry]
    })

    const resolved = await resolveZcodeAppServer(
      { HOME: home },
      {
        agentDefaultEnv: {
          zcode: { ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: explicitCatalog }
        }
      }
    )

    expect(resolved.env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE).toBe(explicitCatalog)
    expect(resolved.env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE).toBe(
      join(home, '.zcode', 'v2', 'provider_config.json')
    )
  })

  it.runIf(process.platform === 'win32')(
    'deduplicates lowercase Windows zcode_personal_provider_config_file against canonical uppercase key',
    async () => {
      const entry = await touchFile(join(root, 'resources', 'glm', 'zcode.cjs'))
      const catalog = await writeCatalog(
        join(root, 'resources', 'config', 'provider', 'zcode-builtin.json')
      )
      const customPersonal = join(root, 'custom', 'provider_config.json')
      mocks.resolveZcodeRuntime.mockResolvedValue({
        kind: 'desktop-bundle',
        command: process.execPath,
        prefixArgs: [entry],
        bundlePath: entry
      })

      const resolved = await resolveZcodeAppServer(
        {
          HOME: home,
          zcode_personal_provider_config_file: customPersonal
        },
        {}
      )

      expect(resolved.env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE).toBe(catalog)
      expect(resolved.env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE).toBe(customPersonal)
      expect('zcode_personal_provider_config_file' in resolved.env).toBe(false)
    }
  )
})
