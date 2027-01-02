import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  ZcodeAppServerExitError,
  ZcodeAppServerRequestError,
  ZcodeAppServerTimeoutError
} from '../../app-server/zcode-app-server-errors'
import type { ResolvedZcodeRuntime } from '../launch/zcode-runtime-resolution'
import { resolveZcodeAppServer } from '../launch/zcode-app-server-launch'
import {
  buildZcodeProviderRuntimeHeadersReply,
  prepareZcodeAccount
} from './zcode-account-config-push'

const savedKey = vi.hoisted((): { value: string | null } => ({ value: null }))
const readZcodePlanApiKeyMock = vi.hoisted(() => vi.fn(async () => savedKey.value))
vi.mock('../../zcode-plan-api-key-store', () => ({
  readZcodePlanApiKey: readZcodePlanApiKeyMock
}))

const originalPlatform = process.platform
afterEach(() => {
  savedKey.value = null
  readZcodePlanApiKeyMock.mockClear()
  Object.defineProperty(process, 'platform', { value: originalPlatform })
})

it.each([
  { platform: 'linux', copied: false },
  { platform: 'win32', copied: true }
])(
  'passes the Desktop catalog only to a Desktop command override on $platform',
  async ({ platform, copied }) => {
    Object.defineProperty(process, 'platform', { value: platform })
    const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-zcode-catalog-')))
    try {
      const entry = join(root, 'resources', 'glm', 'zcode.cjs')
      const catalog = join(root, 'resources', 'config', 'provider', 'zcode-builtin.json')
      await mkdir(join(entry, '..'), { recursive: true })
      await mkdir(join(catalog, '..'), { recursive: true })
      await writeFile(entry, '')
      await writeFile(catalog, JSON.stringify({ revision: 1 }))
      const runtime: ResolvedZcodeRuntime = {
        kind: 'standalone-cli',
        command: process.execPath,
        prefixArgs: [entry]
      }

      const overridden = await prepareZcodeAccount({ HOME: root, USERPROFILE: root }, runtime, {
        agentCmdOverrides: { zcode: `node ${entry}` }
      })
      const plain = await prepareZcodeAccount({ HOME: root, USERPROFILE: root }, runtime, {})

      expect(overridden).toEqual({
        env: {
          ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: copied
            ? expect.stringContaining(join(root, '.zcode', 'v2', 'orca'))
            : catalog,
          ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: join(root, '.zcode', 'v2', 'provider_config.json')
        }
      })
      expect(plain).toEqual({ env: {} })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
)

it('lets only a standalone CLI open without the pushed account', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-zcode-push-')))
  try {
    const catalog = join(root, 'zcode-builtin.json')
    await writeFile(catalog, JSON.stringify({ revision: 1 }))
    savedKey.value = 'saved-key'
    const pushFailingWith = async (kind: ResolvedZcodeRuntime['kind'], error: Error) => {
      const { account } = await prepareZcodeAccount(
        { HOME: root, USERPROFILE: root },
        { kind, command: process.execPath, prefixArgs: [] },
        { agentDefaultEnv: { zcode: { ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: catalog } } }
      )
      if (!account) {
        throw new Error('Expected an account for the saved key')
      }
      return account.push({ request: () => Promise.reject(error) })
    }
    const method = 'provider/updateAccountConfig'
    const refused = new ZcodeAppServerRequestError(method, -32603, 'Host override refused')
    const timedOut = new ZcodeAppServerTimeoutError(method, 10_000)
    const exited = new ZcodeAppServerExitError('exited', 1, null, '', false)
    const aborted = new DOMException('Stopped', 'AbortError')

    await expect(pushFailingWith('standalone-cli', refused)).resolves.toBeUndefined()
    await expect(pushFailingWith('standalone-cli', timedOut)).resolves.toBeUndefined()
    await expect(pushFailingWith('standalone-cli', exited)).rejects.toBe(exited)
    await expect(pushFailingWith('standalone-cli', aborted)).rejects.toBe(aborted)
    await expect(pushFailingWith('desktop-bundle', refused)).rejects.toBe(refused)
    await expect(pushFailingWith('desktop-bundle', timedOut)).rejects.toBe(timedOut)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('skips the saved GLM Coding Plan key for ZCode chats when zcodePlanKeyUsageOnly is enabled', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-zcode-usage-only-')))
  try {
    const entry = join(root, 'resources', 'glm', 'zcode.cjs')
    const catalog = join(root, 'resources', 'config', 'provider', 'zcode-builtin.json')
    await mkdir(join(entry, '..'), { recursive: true })
    await mkdir(join(catalog, '..'), { recursive: true })
    await writeFile(entry, '')
    await writeFile(catalog, JSON.stringify({ revision: 7 }))
    savedKey.value = 'saved-key'

    const standalone: ResolvedZcodeRuntime = {
      kind: 'standalone-cli',
      command: process.execPath,
      prefixArgs: []
    }
    const standaloneResult = await prepareZcodeAccount(
      { HOME: root, USERPROFILE: root },
      standalone,
      {
        zcodePlanSite: 'bigmodel',
        zcodePlanKeyUsageOnly: true
      }
    )
    expect(standaloneResult).toEqual({ env: {} })
    expect(standaloneResult.account).toBeUndefined()
    expect(readZcodePlanApiKeyMock).not.toHaveBeenCalled()

    const overriddenDesktop: ResolvedZcodeRuntime = {
      kind: 'standalone-cli',
      command: process.execPath,
      prefixArgs: [entry]
    }
    const overriddenResult = await prepareZcodeAccount(
      { HOME: root, USERPROFILE: root },
      overriddenDesktop,
      {
        agentCmdOverrides: { zcode: `node ${entry}` },
        zcodePlanSite: 'bigmodel',
        zcodePlanKeyUsageOnly: true
      }
    )
    expect(overriddenResult.account).toBeUndefined()
    expect(overriddenResult.env.ZCODE_APP_SERVER_AUTH_MODE).toBeUndefined()
    expect(overriddenResult.env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE).toBe(
      join(root, '.zcode', 'v2', 'provider_config.json')
    )

    const bundle: ResolvedZcodeRuntime = {
      kind: 'desktop-bundle',
      command: process.execPath,
      prefixArgs: [entry],
      bundlePath: entry
    }
    const bundleResult = await prepareZcodeAccount({ HOME: root, USERPROFILE: root }, bundle, {
      zcodePlanSite: 'bigmodel',
      zcodePlanKeyUsageOnly: true
    })
    expect(bundleResult.account).toBeUndefined()
    expect(bundleResult.env.ZCODE_APP_SERVER_AUTH_MODE).toBeUndefined()
    expect(bundleResult.env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE).toBeDefined()
    expect(bundleResult.env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE).toBe(
      join(root, '.zcode', 'v2', 'provider_config.json')
    )

    const launch = await resolveZcodeAppServer(
      {
        HOME: root,
        USERPROFILE: root,
        ZCODE_APP_SERVER_AUTH_MODE: 'host'
      },
      {
        agentCmdOverrides: { zcode: JSON.stringify(process.execPath) },
        zcodePlanSite: 'bigmodel',
        zcodePlanKeyUsageOnly: true
      }
    )
    expect(launch.account).toBeUndefined()
    expect(launch.env.ZCODE_APP_SERVER_AUTH_MODE).toBeUndefined()
    expect(launch.envToDelete).toContain('ZCODE_APP_SERVER_AUTH_MODE')
    expect(readZcodePlanApiKeyMock).not.toHaveBeenCalled()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it.each([
  { label: 'omitted (legacy default)', usageOnly: undefined },
  { label: 'explicitly false', usageOnly: false }
])(
  'keeps host auth and account config push when zcodePlanKeyUsageOnly is $label',
  async ({ usageOnly }) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-zcode-host-auth-')))
    try {
      const catalog = join(root, 'zcode-builtin.json')
      await writeFile(catalog, JSON.stringify({ revision: 3 }))
      savedKey.value = 'saved-bigmodel-key'

      const prepared = await prepareZcodeAccount(
        { HOME: root, USERPROFILE: root },
        { kind: 'standalone-cli', command: process.execPath, prefixArgs: [] },
        {
          zcodePlanSite: 'bigmodel',
          ...(usageOnly !== undefined ? { zcodePlanKeyUsageOnly: usageOnly } : {}),
          agentDefaultEnv: { zcode: { ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: catalog } }
        }
      )

      expect(prepared.env.ZCODE_APP_SERVER_AUTH_MODE).toBe('host')
      expect(prepared.account).toBeDefined()
      const request = vi.fn().mockResolvedValue(undefined)
      await prepared.account?.push({ request })
      expect(request).toHaveBeenCalledWith(
        'provider/updateAccountConfig',
        expect.objectContaining({
          providers: {
            'account:bigmodel-individual-coding-plan': {
              access: { type: 'zhipu-account', entitled: true }
            }
          },
          states: {
            'account:bigmodel-individual-coding-plan': {
              availability: 'available',
              entitled: true,
              current: true
            }
          }
        }),
        expect.objectContaining({ timeoutMs: 10_000 })
      )

      const codingPlanReply = buildZcodeProviderRuntimeHeadersReply(
        {
          providerId: 'account:bigmodel-individual-coding-plan',
          modelSelection: {
            providerId: 'account:bigmodel-individual-coding-plan',
            modelId: 'glm-5.4'
          }
        },
        prepared.account
      )
      expect(codingPlanReply.response).toMatchObject({
        headersApplied: true,
        requestAuth: { apiKey: 'saved-bigmodel-key' }
      })

      const startPlanReply = buildZcodeProviderRuntimeHeadersReply(
        {
          providerId: 'account:bigmodel-start-plan',
          modelSelection: {
            providerId: 'account:bigmodel-start-plan',
            modelId: 'glm-5.4'
          }
        },
        prepared.account
      )
      expect(startPlanReply.response).toEqual({
        headersApplied: false,
        errorMessage: 'No matching ZCode Coding Plan credentials available in Orca'
      })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
)

it('skips Orca’s saved key when zcodePlanKeyUsageOnly is on, keeping standalone CLI hostless and Desktop bundle on its v2 fallback', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-zcode-v2-fallback-')))
  try {
    const entry = join(root, 'resources', 'glm', 'zcode.cjs')
    const catalog = join(root, 'resources', 'config', 'provider', 'zcode-builtin.json')
    const v2Dir = join(root, '.zcode', 'v2')
    await mkdir(join(entry, '..'), { recursive: true })
    await mkdir(join(catalog, '..'), { recursive: true })
    await mkdir(v2Dir, { recursive: true })
    await writeFile(entry, '')
    await writeFile(catalog, JSON.stringify({ revision: 9 }))
    await writeFile(
      join(v2Dir, 'provider_config.json'),
      JSON.stringify({
        schemaVersion: 1,
        config: {
          providerOrder: [],
          providerConfigRules: { providerRules: [] },
          modelConfigRules: { providerModelRules: [], manualProviderModelRules: [] },
          defaultModelSelection: {
            providerId: 'account:bigmodel-individual-coding-plan',
            modelId: 'GLM-5.3'
          }
        }
      })
    )
    await writeFile(
      join(v2Dir, 'credentials.json'),
      JSON.stringify({
        'account-provider:account:bigmodel-individual-coding-plan:identity': 'acct-v2',
        'account-provider:coding-plan:account:bigmodel-individual-coding-plan:account:acct-v2:api-key':
          'v2-stored-key'
      })
    )

    const env = { HOME: root, USERPROFILE: root, ZCODE_DATA_BASE_DIR: root }
    const standalone: ResolvedZcodeRuntime = {
      kind: 'standalone-cli',
      command: process.execPath,
      prefixArgs: []
    }
    const bundle: ResolvedZcodeRuntime = {
      kind: 'desktop-bundle',
      command: process.execPath,
      prefixArgs: [entry],
      bundlePath: entry
    }

    // With an Orca key saved on zai and usageOnly=true, standalone CLI skips both Orca and v2 push.
    savedKey.value = 'orca-saved-key'
    const standaloneUsageOnly = await prepareZcodeAccount(env, standalone, {
      zcodePlanSite: 'zai',
      zcodePlanKeyUsageOnly: true
    })
    expect(standaloneUsageOnly).toEqual({ env: {} })
    expect(standaloneUsageOnly.account).toBeUndefined()
    expect(readZcodePlanApiKeyMock).not.toHaveBeenCalled()

    // With usageOnly=true on desktop-bundle, Orca’s saved key is skipped and the stored v2 credential is used instead.
    const bundleUsageOnly = await prepareZcodeAccount(env, bundle, {
      zcodePlanSite: 'zai',
      zcodePlanKeyUsageOnly: true
    })
    expect(readZcodePlanApiKeyMock).not.toHaveBeenCalled()
    expect(bundleUsageOnly.env.ZCODE_APP_SERVER_AUTH_MODE).toBe('host')
    expect(bundleUsageOnly.account).toBeDefined()
    const v2Reply = buildZcodeProviderRuntimeHeadersReply(
      {
        providerId: 'account:bigmodel-individual-coding-plan',
        modelSelection: {
          providerId: 'account:bigmodel-individual-coding-plan',
          modelId: 'GLM-5.3'
        }
      },
      bundleUsageOnly.account
    )
    expect(v2Reply.response).toMatchObject({
      headersApplied: true,
      requestAuth: { apiKey: 'v2-stored-key' }
    })
    const orcaSiteReply = buildZcodeProviderRuntimeHeadersReply(
      {
        providerId: 'account:zai-individual-coding-plan',
        modelSelection: {
          providerId: 'account:zai-individual-coding-plan',
          modelId: 'GLM-5.3'
        }
      },
      bundleUsageOnly.account
    )
    expect(orcaSiteReply.response).toEqual({
      headersApplied: false,
      errorMessage: 'No matching ZCode Coding Plan credentials available in Orca'
    })

    // With no saved Orca key and usageOnly false or omitted, desktop-bundle keeps the same v2 fallback.
    savedKey.value = null
    for (const settings of [{ zcodePlanKeyUsageOnly: false }, {}]) {
      const fallback = await prepareZcodeAccount(env, bundle, settings)
      expect(fallback.env.ZCODE_APP_SERVER_AUTH_MODE).toBe('host')
      expect(fallback.account).toBeDefined()
      const reply = buildZcodeProviderRuntimeHeadersReply(
        {
          providerId: 'account:bigmodel-individual-coding-plan',
          modelSelection: {
            providerId: 'account:bigmodel-individual-coding-plan',
            modelId: 'GLM-5.3'
          }
        },
        fallback.account
      )
      expect(reply.response).toMatchObject({
        headersApplied: true,
        requestAuth: { apiKey: 'v2-stored-key' }
      })
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
