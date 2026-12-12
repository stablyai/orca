import { afterEach, expect, it, vi } from 'vitest'
import { join } from 'node:path'
import type * as NodeOs from 'node:os'
import { writeFile } from 'node:fs/promises'
import * as files from '../../../shared/file-content/node-bounded-file-reader'
import { claudePlatformManagedSettings } from './claude-platform-managed-settings'
import { macosManagedPreferences } from './macos-managed-preferences'
import * as folder from '../../claude-accounts/sign-in/claude-account-folder'
import * as registry from '../../windows/windows-native-registry'
import { accountAccessConfigFixture } from './account-access-config.test-fixture'
import { claudeLaunchLogin } from './claude-settings-account-access'

vi.mock('./agent-access-settings-reader', () => ({ readAgentAccessFile: vi.fn() }))
vi.mock('node:os', async (original) => ({
  ...(await original<typeof NodeOs>()),
  userInfo: () => ({ username: 'fixture-owner' })
}))
afterEach(() => vi.restoreAllMocks())

it('does not certify a saved Claude login when a Windows policy supplies another credential', async () => {
  const f = await accountAccessConfigFixture()
  try {
    vi.mocked(claudePlatformManagedSettings).mockRestore()
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    vi.spyOn(folder, 'claudeStateFileAsync').mockResolvedValue(join(f.claude, '.claude.json'))
    const policies = new Map<number, registry.WindowsNativeRegistryValue>()
    const native = vi.spyOn(registry, 'loadWindowsNativeRegistry').mockReturnValue({
      HK: { LM: 1, CU: 2 },
      getRegistryKey: (root, path) =>
        path === 'SOFTWARE\\Policies\\ClaudeCode' && policies.has(root)
          ? { sEtTiNgS: policies.get(root) }
          : null
    })
    const read = () => claudeLaunchLogin(f.env, f.cwd, ['--setting-sources', ''])
    await expect(read()).resolves.toMatchObject({ email: 'engineer@example.org' })
    policies.set(1, { type: 1, value: '{"apiKeyHelper":"never-run-this"}' })
    await expect(read()).resolves.toBeNull()
    policies.set(1, { type: 1, value: '{"effortLevel":"high"}' })
    await expect(read()).resolves.toMatchObject({ email: 'engineer@example.org' })
    policies.clear()
    policies.set(2, { type: 2, value: '{"env":{"ANTHROPIC_API_KEY":"synthetic"}}' })
    await expect(read()).resolves.toBeNull()
    policies.set(2, { type: 2, value: '{"%KEY%":"synthetic"}' })
    await expect(read()).resolves.toBeNull()
    policies.set(2, { type: 1, value: '{broken' })
    await expect(read()).resolves.toBeNull()
    native.mockImplementation(() => {
      throw new Error('unreadable registry')
    })
    await expect(read()).resolves.toBeNull()
  } finally {
    await f.dispose()
  }
})

it.runIf(process.platform === 'darwin')(
  'checks both managed preference scopes before certifying a Claude login',
  async () => {
    const f = await accountAccessConfigFixture()
    try {
      vi.mocked(claudePlatformManagedSettings).mockRestore()
      vi.mocked(macosManagedPreferences).mockRestore()
      const read = () => claudeLaunchLogin(f.env, f.cwd, ['--setting-sources', ''])
      const original = files.readNodeFileWithinLimit
      const machine = join(f.root, 'machine.plist')
      const user = join(f.root, 'user.plist')
      const unexpected: string[] = []
      vi.spyOn(files, 'readNodeFileWithinLimit').mockImplementation((file, limit, options) => {
        if (file === '/Library/Managed Preferences/com.anthropic.claudecode.plist') {
          return original(machine, limit, options)
        }
        if (file === '/Library/Managed Preferences/fixture-owner/com.anthropic.claudecode.plist') {
          return original(user, limit, options)
        }
        if (file.startsWith('/Library/Managed Preferences/')) {
          unexpected.push(file)
          throw new Error('unexpected managed preference path')
        }
        return original(file, limit, options)
      })
      const plist = (name: string) =>
        `<plist version="1.0"><dict><key>${name}</key><string>synthetic</string></dict></plist>`
      await writeFile(machine, plist('model'))
      await expect(read()).resolves.toMatchObject({ email: 'engineer@example.org' })
      await writeFile(user, plist('apiKeyHelper'))
      await expect(read()).resolves.toBeNull()
      await writeFile(user, plist('model'))
      await writeFile(machine, plist('customHeadersHelper'))
      await expect(read()).resolves.toBeNull()
      await writeFile(machine, 'invalid plist')
      await expect(read()).resolves.toBeNull()
      expect(unexpected).toEqual([])
    } finally {
      await f.dispose()
    }
  }
)
