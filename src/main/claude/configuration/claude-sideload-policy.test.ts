import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createClaudeSideloadPolicyReader,
  parseClaudeSideloadPolicyObject
} from './claude-sideload-policy'

describe('claude-sideload-policy', () => {
  const temps: string[] = []

  async function makeTempDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'orca-claude-policy-'))
    temps.push(dir)
    return dir
  }

  afterEach(async () => {
    await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  it('matches only strict boolean disableSideloadFlags === true', () => {
    expect(parseClaudeSideloadPolicyObject({ disableSideloadFlags: true })).toBe(true)
    expect(parseClaudeSideloadPolicyObject({ settings: { disableSideloadFlags: true } })).toBe(true)
    expect(parseClaudeSideloadPolicyObject({ disableSideloadFlags: false })).toBe(false)
    expect(parseClaudeSideloadPolicyObject({ disableSideloadFlags: 'true' })).toBe(false)
    expect(parseClaudeSideloadPolicyObject({ disableSideloadFlags: 1 })).toBe(false)
    expect(parseClaudeSideloadPolicyObject({ policyHelper: '/usr/local/bin/helper' })).toBe(false)
    expect(parseClaudeSideloadPolicyObject({})).toBe(false)
    expect(parseClaudeSideloadPolicyObject(null)).toBe(false)
  })

  it('reads managed-settings.json, managed-settings.d/*.json, and CLAUDE_CODE_MANAGED_SETTINGS_PATH', async () => {
    const root = await makeTempDir()
    const managedDir = join(root, 'managed')
    const dropInDir = join(managedDir, 'managed-settings.d')
    const configDir = join(root, 'cfg')
    await mkdir(dropInDir, { recursive: true })
    await mkdir(configDir, { recursive: true })

    const reader = createClaudeSideloadPolicyReader({ platform: 'linux' })
    const env = { CLAUDE_CODE_MANAGED_SETTINGS_PATH: managedDir }

    // Missing files -> false
    expect(await reader.isRefused({ configDir, env })).toBe(false)

    // Explicit false -> false
    await writeFile(join(managedDir, 'managed-settings.json'), '{"disableSideloadFlags":false}')
    expect(await reader.isRefused({ configDir, env })).toBe(false)

    // Malformed JSON -> false
    await writeFile(join(managedDir, 'managed-settings.json'), '{not-json')
    expect(await reader.isRefused({ configDir, env })).toBe(false)

    // Drop-in file sets true -> true
    await writeFile(join(dropInDir, '10-org.json'), '{"disableSideloadFlags":true}')
    expect(await reader.isRefused({ configDir, env })).toBe(true)

    // Direct .json path in CLAUDE_CODE_MANAGED_SETTINGS_PATH
    const directFile = join(root, 'custom-managed.json')
    await writeFile(directFile, '{"disableSideloadFlags":true}')
    expect(
      await reader.isRefused({
        configDir,
        env: { CLAUDE_CODE_MANAGED_SETTINGS_PATH: directFile }
      })
    ).toBe(true)
  })

  it('isolates remote-settings.json per configDir', async () => {
    const root = await makeTempDir()
    const emptyManaged = join(root, 'empty-managed')
    const workDir = join(root, 'work-claude')
    const personalDir = join(root, 'personal-claude')
    await mkdir(workDir, { recursive: true })
    await mkdir(personalDir, { recursive: true })
    await writeFile(
      join(workDir, 'remote-settings.json'),
      JSON.stringify({ settings: { disableSideloadFlags: true } })
    )
    await writeFile(
      join(personalDir, 'remote-settings.json'),
      JSON.stringify({ disableSideloadFlags: false })
    )

    const reader = createClaudeSideloadPolicyReader({ platform: 'linux' })
    const env = { CLAUDE_CODE_MANAGED_SETTINGS_PATH: emptyManaged }
    expect(await reader.isRefused({ configDir: workDir, env })).toBe(true)
    expect(await reader.isRefused({ configDir: personalDir, env })).toBe(false)
  })

  it('parses macOS MDM preferences with memoization and single in-flight dedupe', async () => {
    const root = await makeTempDir()
    const env = { CLAUDE_CODE_MANAGED_SETTINGS_PATH: join(root, 'none') }
    const configDir = join(root, 'cfg')
    let now = 1_000

    let resolveRead!: (value: boolean) => void
    const deferred = new Promise<boolean>((resolve) => {
      resolveRead = resolve
    })
    const readMacOs = vi.fn(() => deferred)
    const reader = createClaudeSideloadPolicyReader({
      platform: 'darwin',
      now: () => now,
      readMacOsManagedPreferences: readMacOs
    })

    // Two concurrent calls share one in-flight probe.
    const p1 = reader.isRefused({ configDir, env })
    const p2 = reader.isRefused({ configDir, env })
    await vi.waitFor(() => expect(readMacOs).toHaveBeenCalledTimes(1))
    resolveRead(false)
    expect(await Promise.all([p1, p2])).toEqual([false, false])
    expect(readMacOs).toHaveBeenCalledTimes(1)

    // Within 5-minute TTL -> memoized.
    now += 60_000
    expect(await reader.isRefused({ configDir, env })).toBe(false)
    expect(readMacOs).toHaveBeenCalledTimes(1)

    // Past 5-minute TTL -> re-reads and observes true.
    now += 5 * 60_000
    readMacOs.mockResolvedValueOnce(true)
    expect(await reader.isRefused({ configDir, env })).toBe(true)
    expect(readMacOs).toHaveBeenCalledTimes(2)
  })

  it('reads Windows HKLM and HKCU Policies\\ClaudeCode via native registry', async () => {
    const root = await makeTempDir()
    const env = { CLAUDE_CODE_MANAGED_SETTINGS_PATH: join(root, 'none') }
    const configDir = join(root, 'cfg')
    const keys = new Map<string, Record<string, { value?: unknown }>>()
    const loadRegistry = () => ({
      HK: { CU: 1, LM: 2 },
      getRegistryKey: (rootKey: number, path: string) => keys.get(`${rootKey}:${path}`) ?? null
    })

    const reader = createClaudeSideloadPolicyReader({
      platform: 'win32',
      loadWindowsRegistry: loadRegistry
    })
    expect(await reader.isRefused({ configDir, env })).toBe(false)

    keys.set('2:SOFTWARE\\Policies\\ClaudeCode', {
      Settings: { value: '{"disableSideloadFlags":false}' }
    })
    expect(await reader.isRefused({ configDir, env })).toBe(false)

    keys.set('1:SOFTWARE\\Policies\\ClaudeCode', {
      Settings: { value: '{"disableSideloadFlags":true}' }
    })
    expect(await reader.isRefused({ configDir, env })).toBe(true)
  })

  it('consults runtime refusal fallback for the config dir', async () => {
    const root = await makeTempDir()
    const env = { CLAUDE_CODE_MANAGED_SETTINGS_PATH: join(root, 'none') }
    const configDir = join(root, 'cfg')
    const hasRuntimeRefusal = vi.fn((dir: string) => dir === configDir)

    const reader = createClaudeSideloadPolicyReader({
      platform: 'linux',
      hasRuntimeRefusal
    })
    expect(await reader.isRefused({ configDir, env })).toBe(true)
    expect(await reader.isRefused({ configDir: join(root, 'other'), env })).toBe(false)
  })
})
