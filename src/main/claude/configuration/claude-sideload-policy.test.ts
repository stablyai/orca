import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BYTE_ORDER_MARK } from '../../../shared/text/byte-order-mark'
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
    expect(await reader.isRefused({ configDir, env })).toBe(false)
    await writeFile(join(managedDir, 'managed-settings.json'), '{"disableSideloadFlags":false}')
    expect(await reader.isRefused({ configDir, env })).toBe(false)
    await writeFile(join(managedDir, 'managed-settings.json'), '{not-json')
    expect(await reader.isRefused({ configDir, env })).toBe(false)
    await writeFile(join(dropInDir, '10-org.json'), '{"disableSideloadFlags":true}')
    expect(await reader.isRefused({ configDir, env })).toBe(true)
    const directFile = join(root, 'custom-managed.json')
    await writeFile(directFile, '{"disableSideloadFlags":true}')
    expect(
      await reader.isRefused({ configDir, env: { CLAUDE_CODE_MANAGED_SETTINGS_PATH: directFile } })
    ).toBe(true)
  })

  it('isolates remote-settings.json per configDir', async () => {
    const root = await makeTempDir()
    const [workDir, personalDir] = [join(root, 'work-claude'), join(root, 'personal-claude')]
    await Promise.all([
      mkdir(workDir, { recursive: true }),
      mkdir(personalDir, { recursive: true })
    ])
    await Promise.all([
      writeFile(
        join(workDir, 'remote-settings.json'),
        '{"settings":{"disableSideloadFlags":true}}'
      ),
      writeFile(join(personalDir, 'remote-settings.json'), '{"disableSideloadFlags":false}')
    ])
    const reader = createClaudeSideloadPolicyReader({ platform: 'linux' })
    const env = { CLAUDE_CODE_MANAGED_SETTINGS_PATH: join(root, 'empty-managed') }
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

    // Two concurrent calls share one in-flight probe, then memoize for 5 min, then refresh.
    const p1 = reader.isRefused({ configDir, env })
    const p2 = reader.isRefused({ configDir, env })
    await vi.waitFor(() => expect(readMacOs).toHaveBeenCalledTimes(1))
    resolveRead(false)
    expect(await Promise.all([p1, p2])).toEqual([false, false])
    now += 60_000
    expect(await reader.isRefused({ configDir, env })).toBe(false)
    expect(readMacOs).toHaveBeenCalledTimes(1)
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
    const reader = createClaudeSideloadPolicyReader({
      platform: 'linux',
      hasRuntimeRefusal: (dir) => dir === configDir
    })
    expect(await reader.isRefused({ configDir, env })).toBe(true)
    expect(await reader.isRefused({ configDir: join(root, 'other'), env })).toBe(false)
  })

  it('caps drop-in files at 64 in reverse precedence order with sequential reads', async () => {
    const root = await makeTempDir()
    const managedDir = join(root, 'managed')
    const dropInDir = join(managedDir, 'managed-settings.d')
    const configDir = join(root, 'cfg')
    await mkdir(dropInDir, { recursive: true })
    await mkdir(configDir, { recursive: true })

    await writeFile(join(managedDir, 'managed-settings.json'), '{"disableSideloadFlags":true}')
    for (let i = 0; i < 80; i++) {
      const prefix = String(i).padStart(2, '0')
      const content =
        i === 10
          ? '{"disableSideloadFlags":true}'
          : i === 79
            ? '{"disableSideloadFlags":false}'
            : '{}'
      await writeFile(join(dropInDir, `${prefix}-policy.json`), content)
    }

    let inFlight = 0
    let maxConcurrency = 0
    let readCount = 0
    const { readFile } = await import('node:fs/promises')
    const reader = createClaudeSideloadPolicyReader({
      platform: 'linux',
      readTextFile: async (filePath) => {
        if (filePath.includes('managed-settings.d')) {
          inFlight++
          maxConcurrency = Math.max(maxConcurrency, inFlight)
          readCount++
          try {
            return await readFile(filePath, 'utf8')
          } finally {
            inFlight--
          }
        }
        return readFile(filePath, 'utf8')
      }
    })

    // Highest-precedence 79-policy.json (false) wins immediately on reverse scan.
    expect(
      await reader.isRefused({ configDir, env: { CLAUDE_CODE_MANAGED_SETTINGS_PATH: managedDir } })
    ).toBe(false)
    expect(readCount).toBe(1)
    expect(maxConcurrency).toBe(1)

    // Remove 79-policy.json -> scans at most 64 highest-precedence files (78..15), skips 10-policy.json, falls back to managed-settings.json (true).
    await rm(join(dropInDir, '79-policy.json'))
    readCount = 0
    expect(
      await reader.isRefused({ configDir, env: { CLAUDE_CODE_MANAGED_SETTINGS_PATH: managedDir } })
    ).toBe(true)
    expect(readCount).toBeLessThanOrEqual(64)
    expect(maxConcurrency).toBe(1)
  })

  it('caches parsed JSON files by stat mtime+size and invalidates on edit', async () => {
    const root = await makeTempDir()
    const [managedDir, configDir] = [join(root, 'managed'), join(root, 'cfg')]
    await Promise.all([
      mkdir(managedDir, { recursive: true }),
      mkdir(configDir, { recursive: true })
    ])
    const managedFile = join(managedDir, 'managed-settings.json')
    await writeFile(managedFile, '{"disableSideloadFlags":false}')
    let readCount = 0
    const { readFile } = await import('node:fs/promises')
    const reader = createClaudeSideloadPolicyReader({
      platform: 'linux',
      readTextFile: (p) => {
        if (p === managedFile) {
          readCount++
        }
        return readFile(p, 'utf8')
      }
    })
    const env = { CLAUDE_CODE_MANAGED_SETTINGS_PATH: managedDir }
    for (let i = 0; i < 20; i++) {
      expect(await reader.isRefused({ configDir, env })).toBe(false)
    }
    expect(readCount).toBe(1)
    await writeFile(managedFile, '{"disableSideloadFlags": true, "v": 2}')
    expect(await reader.isRefused({ configDir, env })).toBe(true)
    expect(readCount).toBe(2)
  })

  it('skips user remote-settings and runtime refusals when machineOnly is true (WSL isolation) and skips WSL UNC paths', async () => {
    const root = await makeTempDir()
    const emptyManaged = join(root, 'empty-managed')
    const configDir = join(root, 'win-work')
    await mkdir(configDir, { recursive: true })
    await writeFile(join(configDir, 'remote-settings.json'), '{"disableSideloadFlags":true}')

    const reader = createClaudeSideloadPolicyReader({
      platform: 'win32',
      loadWindowsRegistry: () => ({ HK: { CU: 1, LM: 2 }, getRegistryKey: () => null }),
      hasRuntimeRefusal: () => true
    })

    // Host launch sees Windows user's remote-settings / runtime refusal.
    expect(
      await reader.isRefused({
        configDir,
        env: { CLAUDE_CODE_MANAGED_SETTINGS_PATH: emptyManaged }
      })
    ).toBe(true)
    // WSL launch passes machineOnly: true so Windows work account does not bleed into WSL.
    expect(
      await reader.isRefused({
        configDir,
        env: { CLAUDE_CODE_MANAGED_SETTINGS_PATH: emptyManaged },
        machineOnly: true
      })
    ).toBe(false)
    // WSL UNC path on win32 is skipped without touching the filesystem.
    const readSpy = vi.fn()
    const uncReader = createClaudeSideloadPolicyReader({
      platform: 'win32',
      loadWindowsRegistry: () => ({ HK: { CU: 1, LM: 2 }, getRegistryKey: () => null }),
      readTextFile: readSpy
    })
    expect(
      await uncReader.isRefused({
        configDir: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\.claude',
        env: { CLAUDE_CODE_MANAGED_SETTINGS_PATH: '\\\\wsl$\\Ubuntu\\etc\\claude-code' }
      })
    ).toBe(false)
    expect(readSpy).not.toHaveBeenCalled()
  })

  it('matches Windows env vars and registry Settings value case-insensitively', async () => {
    const root = await makeTempDir()
    const managedDir = join(root, 'managed')
    await mkdir(managedDir, { recursive: true })
    await writeFile(join(managedDir, 'managed-settings.json'), '{"disableSideloadFlags":true}')
    const noReg = () => ({ HK: { CU: 1, LM: 2 }, getRegistryKey: () => null })
    const envReader = createClaudeSideloadPolicyReader({
      platform: 'win32',
      loadWindowsRegistry: noReg
    })
    expect(
      await envReader.isRefused({
        configDir: join(root, 'cfg'),
        env: { Claude_Code_Managed_Settings_Path: managedDir }
      })
    ).toBe(true)
    const regReader = createClaudeSideloadPolicyReader({
      platform: 'win32',
      loadWindowsRegistry: () => ({
        HK: { CU: 1, LM: 2 },
        getRegistryKey: (k) =>
          k === 2 ? { settings: { value: '{"disableSideloadFlags":true}' } } : null
      })
    })
    expect(
      await regReader.isRefused({
        configDir: join(root, 'cfg'),
        env: { Claude_Code_Managed_Settings_Path: join(root, 'none') }
      })
    ).toBe(true)
  })

  it('short-circuits to true on managed or platform refusal even when remote-settings.json stalls', async () => {
    const root = await makeTempDir()
    const managedDir = join(root, 'managed')
    const configDir = join(root, 'cfg')
    await Promise.all([
      mkdir(managedDir, { recursive: true }),
      mkdir(configDir, { recursive: true })
    ])
    await Promise.all([
      writeFile(join(managedDir, 'managed-settings.json'), '{"disableSideloadFlags":true}'),
      writeFile(join(configDir, 'remote-settings.json'), '{}')
    ])
    const { readFile } = await import('node:fs/promises')
    const releasers: (() => void)[] = []
    const stalledRemote = (p: string) =>
      p.endsWith('remote-settings.json')
        ? new Promise<string>((r) => releasers.push(() => r('{}')))
        : readFile(p, 'utf8')
    try {
      const managedReader = createClaudeSideloadPolicyReader({
        platform: 'linux',
        lookupDeadlineMs: 1_000,
        readTextFile: stalledRemote
      })
      expect(
        await managedReader.isRefused({
          configDir,
          env: { CLAUDE_CODE_MANAGED_SETTINGS_PATH: managedDir }
        })
      ).toBe(true)

      const macReader = createClaudeSideloadPolicyReader({
        platform: 'darwin',
        lookupDeadlineMs: 1_000,
        readTextFile: stalledRemote,
        readMacOsManagedPreferences: async () => true
      })
      expect(
        await macReader.isRefused({
          configDir,
          env: { CLAUDE_CODE_MANAGED_SETTINGS_PATH: join(root, 'none') }
        })
      ).toBe(true)
    } finally {
      releasers.forEach((release) => release())
    }
  })

  it('honors a policy file saved with a UTF-8 BOM', async () => {
    const managedDir = await makeTempDir()
    await writeFile(
      join(managedDir, 'managed-settings.json'),
      `${BYTE_ORDER_MARK}{"disableSideloadFlags":true}`
    )
    const reader = createClaudeSideloadPolicyReader({ platform: 'linux' })
    const env = { CLAUDE_CODE_MANAGED_SETTINGS_PATH: managedDir }
    expect(await reader.isRefused({ configDir: join(managedDir, 'cfg'), env })).toBe(true)
  })
})
