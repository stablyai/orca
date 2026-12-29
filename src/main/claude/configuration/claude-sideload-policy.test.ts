import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createClaudeSideloadPolicyReader,
  parseClaudeSideloadPolicyObject,
  parseClaudeSideloadPolicyValue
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

  it('parses disableSideloadFlags nested under Settings with top-level > settings > Settings precedence', () => {
    expect(parseClaudeSideloadPolicyValue({ Settings: { disableSideloadFlags: true } })).toBe(true)
    expect(parseClaudeSideloadPolicyObject({ Settings: { disableSideloadFlags: true } })).toBe(true)
    expect(parseClaudeSideloadPolicyValue({ Settings: { disableSideloadFlags: false } })).toBe(
      false
    )
    expect(
      parseClaudeSideloadPolicyValue({
        disableSideloadFlags: false,
        Settings: { disableSideloadFlags: true }
      })
    ).toBe(false)
    expect(
      parseClaudeSideloadPolicyValue({
        settings: { disableSideloadFlags: false },
        Settings: { disableSideloadFlags: true }
      })
    ).toBe(false)
    expect(
      parseClaudeSideloadPolicyValue({
        settings: { disableSideloadFlags: 'true' },
        Settings: { disableSideloadFlags: true }
      })
    ).toBe(true)
    expect(
      parseClaudeSideloadPolicyValue({ Settings: { disableSideloadFlags: 'true' } })
    ).toBeUndefined()
  })

  it('honors disableSideloadFlags nested under Settings in parsed policy JSON', async () => {
    const root = await makeTempDir()
    const managedDir = join(root, 'managed')
    const dropInDir = join(managedDir, 'managed-settings.d')
    const configDir = join(root, 'cfg')
    await mkdir(dropInDir, { recursive: true })
    await mkdir(configDir, { recursive: true })

    const reader = createClaudeSideloadPolicyReader({ platform: 'linux' })
    const env = { CLAUDE_CODE_MANAGED_SETTINGS_PATH: managedDir }

    await writeFile(
      join(managedDir, 'managed-settings.json'),
      '{"Settings":{"disableSideloadFlags":true}}'
    )
    expect(await reader.isRefused({ configDir, env })).toBe(true)

    await writeFile(join(dropInDir, '20-allow.json'), '{"Settings":{"disableSideloadFlags":false}}')
    expect(await reader.isRefused({ configDir, env })).toBe(false)
  })
})
