import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { ResolvedZcodeRuntime } from '../launch/zcode-runtime-resolution'
import { prepareZcodeAccount } from './zcode-account-config-push'

vi.mock('../../zcode-plan-api-key-store', () => ({ readZcodePlanApiKey: async () => null }))

const originalPlatform = process.platform
afterEach(() => {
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
