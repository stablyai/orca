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
import { prepareZcodeAccount } from './zcode-account-config-push'

const savedKey = vi.hoisted((): { value: string | null } => ({ value: null }))
vi.mock('../../zcode-plan-api-key-store', () => ({
  readZcodePlanApiKey: async () => savedKey.value
}))

const originalPlatform = process.platform
afterEach(() => {
  savedKey.value = null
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
