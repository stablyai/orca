import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ZcodeAppServerConnection } from '../../app-server/zcode-app-server-connection-types'
import type * as ZcodeRuntimeResolution from '../launch/zcode-runtime-resolution'
import type { ResolvedZcodeRuntime } from '../launch/zcode-runtime-resolution'

const mocks = vi.hoisted(() => ({
  readZcodePlanApiKey: vi.fn<() => Promise<string | null>>(async () => null),
  readZcodeV2PlanCredential: vi.fn(() => ({ status: 'missing' as const })),
  resolveZcodeCli: vi.fn<() => Promise<ResolvedZcodeRuntime>>()
}))

vi.mock('../../zcode-plan-api-key-store', () => ({
  readZcodePlanApiKey: mocks.readZcodePlanApiKey
}))

vi.mock('../../zcode-v2-plan-credentials', () => ({
  localZcodeCredentialHost: () => ({ home: tmpdir(), env: {}, platform: process.platform }),
  readZcodeV2PlanCredential: mocks.readZcodeV2PlanCredential
}))

vi.mock('../launch/zcode-runtime-resolution', async (importOriginal) => {
  const actual = await importOriginal<typeof ZcodeRuntimeResolution>()
  return {
    ...actual,
    resolveZcodeCli: mocks.resolveZcodeCli
  }
})

import { prepareZcodeAccount } from './zcode-account-config-push'

async function writeCatalog(filePath: string, revision = 42): Promise<string> {
  await mkdir(join(filePath, '..'), { recursive: true })
  await writeFile(filePath, JSON.stringify({ revision }), 'utf8')
  return filePath
}

async function touchFile(filePath: string): Promise<string> {
  await mkdir(join(filePath, '..'), { recursive: true })
  await writeFile(filePath, '// stub zcode entry\n', 'utf8')
  return filePath
}

function expectedRevision(catalogPath: string, revision = 42): string {
  const sourceKey = createHash('sha256').update(catalogPath).digest('hex')
  return `zcode-builtin:${revision}:${sourceKey}`
}

describe('prepareZcodeAccount catalog resolution and paired env injection', () => {
  let root: string
  let home: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-zcode-catalog-'))
    home = join(root, 'home')
    await mkdir(home, { recursive: true })
    mocks.readZcodePlanApiKey.mockReset().mockResolvedValue(null)
    mocks.readZcodeV2PlanCredential.mockReset().mockReturnValue({ status: 'missing' })
    mocks.resolveZcodeCli.mockReset().mockResolvedValue({
      kind: 'standalone-cli',
      command: 'zcode',
      prefixArgs: []
    })
  })

  afterEach(async () => {
    if (root) {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('finds 4.2.1 provider/zcode-builtin.json and injects paired env vars without credentials', async () => {
    const entry = await touchFile(join(root, 'glm', 'zcode.cjs'))
    const catalog = await writeCatalog(join(root, 'glm', 'provider', 'zcode-builtin.json'))
    const runtime: ResolvedZcodeRuntime = {
      kind: 'desktop-bundle',
      command: process.execPath,
      prefixArgs: [entry],
      bundlePath: entry
    }

    const prepared = await prepareZcodeAccount({ HOME: home }, runtime, {})

    expect(prepared.account).toBeUndefined()
    expect(prepared.env).toEqual({
      ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: catalog,
      ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: join(home, '.zcode', 'v2', 'provider_config.json')
    })
  })

  it('finds 4.2.4 desktop ../config/provider/zcode-builtin.json without credentials', async () => {
    const entry = await touchFile(join(root, 'resources', 'glm', 'zcode.cjs'))
    const catalog = await writeCatalog(
      join(root, 'resources', 'config', 'provider', 'zcode-builtin.json')
    )
    const runtime: ResolvedZcodeRuntime = {
      kind: 'desktop-bundle',
      command: process.execPath,
      prefixArgs: [entry],
      bundlePath: entry
    }

    const prepared = await prepareZcodeAccount({ HOME: home }, runtime, {})

    expect(prepared.account).toBeUndefined()
    expect(prepared.env).toEqual({
      ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: catalog,
      ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: join(home, '.zcode', 'v2', 'provider_config.json')
    })
  })

  it('finds ../config/provider/zcode-builtin.json when launched via agentCmdOverrides without credentials', async () => {
    const entry = await touchFile(join(root, 'resources', 'glm', 'zcode.cjs'))
    const catalog = await writeCatalog(
      join(root, 'resources', 'config', 'provider', 'zcode-builtin.json')
    )
    const runtime: ResolvedZcodeRuntime = {
      kind: 'standalone-cli',
      command: process.execPath,
      prefixArgs: [entry]
    }

    const prepared = await prepareZcodeAccount({ HOME: home }, runtime, {
      agentCmdOverrides: { zcode: `${process.execPath} ${entry}` }
    })

    expect(prepared.account).toBeUndefined()
    expect(prepared.env).toEqual({
      ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: catalog,
      ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: join(home, '.zcode', 'v2', 'provider_config.json')
    })
  })

  it('finds ../config/provider/zcode-builtin.json via agentCmdOverrides with credentials and pushes matching revision', async () => {
    const entry = await touchFile(join(root, 'resources', 'glm', 'zcode.cjs'))
    const catalog = await writeCatalog(
      join(root, 'resources', 'config', 'provider', 'zcode-builtin.json'),
      17
    )
    mocks.readZcodePlanApiKey.mockResolvedValue('test-api-key')
    const runtime: ResolvedZcodeRuntime = {
      kind: 'standalone-cli',
      command: process.execPath,
      prefixArgs: [entry]
    }

    const prepared = await prepareZcodeAccount({ HOME: home }, runtime, {
      agentCmdOverrides: { zcode: entry },
      zcodePlanSite: 'zai'
    })

    expect(prepared.env).toEqual({
      ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: catalog,
      ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: join(home, '.zcode', 'v2', 'provider_config.json'),
      ZCODE_APP_SERVER_AUTH_MODE: 'host'
    })
    const request = vi.fn<
      (method: string, params?: unknown, options?: unknown) => Promise<unknown>
    >(async () => ({}))
    const connection: Pick<ZcodeAppServerConnection, 'request'> = {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- test double returns an empty RPC ack
      request: request as ZcodeAppServerConnection['request']
    }
    await prepared.account?.push(connection)
    expect(request).toHaveBeenCalledWith(
      'provider/updateAccountConfig',
      expect.objectContaining({
        basedOnZCodeBuiltinRevision: expectedRevision(catalog, 17)
      }),
      expect.objectContaining({ timeoutMs: 10_000 })
    )
  })

  it('prefers provider/zcode-builtin.json over ../config/provider/zcode-builtin.json', async () => {
    const entry = await touchFile(join(root, 'resources', 'glm', 'zcode.cjs'))
    const sameDirCatalog = await writeCatalog(
      join(root, 'resources', 'glm', 'provider', 'zcode-builtin.json'),
      10
    )
    await writeCatalog(join(root, 'resources', 'config', 'provider', 'zcode-builtin.json'), 20)
    const runtime: ResolvedZcodeRuntime = {
      kind: 'desktop-bundle',
      command: process.execPath,
      prefixArgs: [entry],
      bundlePath: entry
    }

    const prepared = await prepareZcodeAccount({ HOME: home }, runtime, {})

    expect(prepared.env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE).toBe(sameDirCatalog)
  })

  it('finds standalone npm CLI ../vendor/provider/zcode-builtin.json without credentials', async () => {
    const entry = await touchFile(join(root, 'pkg', 'bin', 'zcode.cjs'))
    const catalog = await writeCatalog(
      join(root, 'pkg', 'vendor', 'provider', 'zcode-builtin.json')
    )
    const runtime: ResolvedZcodeRuntime = {
      kind: 'standalone-cli',
      command: process.execPath,
      prefixArgs: [entry]
    }

    const prepared = await prepareZcodeAccount({ HOME: home }, runtime, {})

    expect(prepared.env).toEqual({
      ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: catalog,
      ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: join(home, '.zcode', 'v2', 'provider_config.json')
    })
  })

  it('finds nested node_modules/zcode-app-cli/vendor/provider/zcode-builtin.json without credentials', async () => {
    const entry = await touchFile(join(root, 'bin', 'zcode.cjs'))
    const catalog = await writeCatalog(
      join(root, 'bin', 'node_modules', 'zcode-app-cli', 'vendor', 'provider', 'zcode-builtin.json')
    )
    const runtime: ResolvedZcodeRuntime = {
      kind: 'standalone-cli',
      command: process.execPath,
      prefixArgs: [entry]
    }

    const prepared = await prepareZcodeAccount({ HOME: home }, runtime, {})

    expect(prepared.env).toEqual({
      ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: catalog,
      ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: join(home, '.zcode', 'v2', 'provider_config.json')
    })
  })

  it('falls back to CLI on PATH when an override wrapper has no adjacent catalog', async () => {
    const wrapper = await touchFile(join(root, 'wrappers', 'zcode-wrapper.cmd'))
    const cliEntry = await touchFile(join(root, 'resources', 'glm', 'zcode.cjs'))
    const catalog = await writeCatalog(
      join(root, 'resources', 'config', 'provider', 'zcode-builtin.json')
    )
    mocks.resolveZcodeCli.mockResolvedValue({
      kind: 'standalone-cli',
      command: process.execPath,
      prefixArgs: [cliEntry]
    })
    const runtime: ResolvedZcodeRuntime = {
      kind: 'standalone-cli',
      command: wrapper,
      prefixArgs: []
    }

    const prepared = await prepareZcodeAccount({ HOME: home }, runtime, {
      agentCmdOverrides: { zcode: wrapper }
    })

    expect(prepared.env).toEqual({
      ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: catalog,
      ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: join(home, '.zcode', 'v2', 'provider_config.json')
    })
  })

  it('injects paired env vars for explicit ZCODE_BUILTIN_PROVIDER_CONFIG_FILE and preserves personal config path', async () => {
    const explicitCatalog = await writeCatalog(join(root, 'custom', 'zcode-builtin.json'))
    const customPersonal = join(root, 'custom', 'provider_config.json')
    const runtime: ResolvedZcodeRuntime = {
      kind: 'standalone-cli',
      command: 'zcode',
      prefixArgs: []
    }

    const prepared = await prepareZcodeAccount(
      { HOME: home, ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: customPersonal },
      runtime,
      {
        agentDefaultEnv: {
          zcode: { ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: explicitCatalog }
        }
      }
    )

    expect(prepared.env).toEqual({
      ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: explicitCatalog,
      ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: customPersonal
    })
  })

  it('auto-fills default ZCODE_PERSONAL_PROVIDER_CONFIG_FILE when only explicit builtin config is set', async () => {
    const explicitCatalog = await writeCatalog(join(root, 'custom', 'zcode-builtin.json'))
    const runtime: ResolvedZcodeRuntime = {
      kind: 'standalone-cli',
      command: 'zcode',
      prefixArgs: []
    }

    const prepared = await prepareZcodeAccount({ HOME: home }, runtime, {
      agentDefaultEnv: {
        zcode: { ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: explicitCatalog }
      }
    })

    expect(prepared.env).toEqual({
      ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: explicitCatalog,
      ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: join(home, '.zcode', 'v2', 'provider_config.json')
    })
  })

  it('falls back to ../config/provider/zcode-builtin.json when provider/zcode-builtin.json is invalid JSON or lacks revision', async () => {
    const entry = await touchFile(join(root, 'resources', 'glm', 'zcode.cjs'))
    const badPath = join(root, 'resources', 'glm', 'provider', 'zcode-builtin.json')
    await mkdir(join(badPath, '..'), { recursive: true })
    await writeFile(badPath, '{not valid json', 'utf8')
    const goodCatalog = await writeCatalog(
      join(root, 'resources', 'config', 'provider', 'zcode-builtin.json'),
      55
    )
    const runtime: ResolvedZcodeRuntime = {
      kind: 'desktop-bundle',
      command: process.execPath,
      prefixArgs: [entry],
      bundlePath: entry
    }

    const fromBadJson = await prepareZcodeAccount({ HOME: home }, runtime, {})
    expect(fromBadJson.env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE).toBe(goodCatalog)

    await writeFile(badPath, JSON.stringify({}), 'utf8')
    const fromMissingRevision = await prepareZcodeAccount({ HOME: home }, runtime, {})
    expect(fromMissingRevision.env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE).toBe(goodCatalog)
  })

  it('rethrows invalid catalog error when no fallback candidate exists', async () => {
    const entry = await touchFile(join(root, 'resources', 'glm', 'zcode.cjs'))
    const badPath = join(root, 'resources', 'glm', 'provider', 'zcode-builtin.json')
    await mkdir(join(badPath, '..'), { recursive: true })
    await writeFile(badPath, JSON.stringify({}), 'utf8')
    const runtime: ResolvedZcodeRuntime = {
      kind: 'desktop-bundle',
      command: process.execPath,
      prefixArgs: [entry],
      bundlePath: entry
    }

    await expect(prepareZcodeAccount({ HOME: home }, runtime, {})).rejects.toThrow(
      'Invalid ZCode built-in model catalog revision.'
    )
  })

  it('falls back to CLI on PATH for .ps1 wrapper overrides without adjacent catalog', async () => {
    const wrapper = await touchFile(join(root, 'wrappers', 'zcode-wrapper.ps1'))
    const cliEntry = await touchFile(join(root, 'resources', 'glm', 'zcode.cjs'))
    const catalog = await writeCatalog(
      join(root, 'resources', 'config', 'provider', 'zcode-builtin.json')
    )
    mocks.resolveZcodeCli.mockResolvedValue({
      kind: 'standalone-cli',
      command: process.execPath,
      prefixArgs: [cliEntry]
    })
    const runtime: ResolvedZcodeRuntime = {
      kind: 'standalone-cli',
      command: wrapper,
      prefixArgs: []
    }

    const prepared = await prepareZcodeAccount({ HOME: home }, runtime, {
      agentCmdOverrides: { zcode: wrapper }
    })

    expect(prepared.env).toEqual({
      ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: catalog,
      ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: join(home, '.zcode', 'v2', 'provider_config.json')
    })
  })

  it('returns empty env when no catalog is found without credentials or entrypoint is missing', async () => {
    const missingEntry = join(root, 'does-not-exist', 'zcode.cjs')
    const runtime: ResolvedZcodeRuntime = {
      kind: 'standalone-cli',
      command: process.execPath,
      prefixArgs: [missingEntry]
    }

    const prepared = await prepareZcodeAccount({ HOME: home }, runtime, {})

    expect(prepared).toEqual({ env: {} })
  })

  it('returns empty env without credentials when wrapper CLI fallback throws or finds a corrupt catalog', async () => {
    const wrapper = await touchFile(join(root, 'wrappers', 'zcode-wrapper.cmd'))
    const runtime: ResolvedZcodeRuntime = {
      kind: 'standalone-cli',
      command: wrapper,
      prefixArgs: []
    }
    mocks.resolveZcodeCli.mockRejectedValueOnce(new Error('cliMissing'))
    expect(
      await prepareZcodeAccount({ HOME: home }, runtime, {
        agentCmdOverrides: { zcode: wrapper }
      })
    ).toEqual({ env: {} })

    const cliEntry = await touchFile(join(root, 'bad-cli', 'zcode.cjs'))
    const badCatalog = join(root, 'bad-cli', 'provider', 'zcode-builtin.json')
    await mkdir(join(badCatalog, '..'), { recursive: true })
    await writeFile(badCatalog, '{not valid json', 'utf8')
    mocks.resolveZcodeCli.mockResolvedValueOnce({
      kind: 'standalone-cli',
      command: process.execPath,
      prefixArgs: [cliEntry]
    })
    expect(
      await prepareZcodeAccount({ HOME: home }, runtime, {
        agentCmdOverrides: { zcode: wrapper }
      })
    ).toEqual({ env: {} })
  })

  it('rethrows wrapper CLI fallback error when credentials exist', async () => {
    const wrapper = await touchFile(join(root, 'wrappers', 'zcode-wrapper.cmd'))
    mocks.readZcodePlanApiKey.mockResolvedValue('test-api-key')
    mocks.resolveZcodeCli.mockRejectedValueOnce(new Error('cliMissing'))
    const runtime: ResolvedZcodeRuntime = {
      kind: 'standalone-cli',
      command: wrapper,
      prefixArgs: []
    }

    await expect(
      prepareZcodeAccount({ HOME: home }, runtime, {
        agentCmdOverrides: { zcode: wrapper }
      })
    ).rejects.toThrow('cliMissing')
  })

  it('throws when credentials exist and no catalog can be located', async () => {
    const entry = await touchFile(join(root, 'isolated', 'zcode.cjs'))
    mocks.readZcodePlanApiKey.mockResolvedValue('test-api-key')
    const runtime: ResolvedZcodeRuntime = {
      kind: 'standalone-cli',
      command: process.execPath,
      prefixArgs: [entry]
    }

    await expect(prepareZcodeAccount({ HOME: home }, runtime, {})).rejects.toThrow(
      'ZCODE_BUILTIN_PROVIDER_CONFIG_FILE'
    )
  })
})
