import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Os from 'node:os'

const home = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async (original) => {
  const os = await original<typeof Os>()
  return { ...os, homedir: () => home.dir, default: { ...os, homedir: () => home.dir } }
})
vi.mock('../agent-hooks/installation/scripts/windows-native-hook-publish', () => ({
  publishBundledWindowsNativeHookExecutable: vi.fn(async () => {})
}))

import { AntigravityHookService } from './hook-service'

const originalPlatform = process.platform
const scriptPath = (): string => join(home.dir, '.orca', 'agent-hooks', 'antigravity-hook.cmd')

beforeEach(() => {
  home.dir = mkdtempSync(join(tmpdir(), 'antigravity-runtime-path-'))
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
  rmSync(home.dir, { recursive: true, force: true })
})

describe('AntigravityHookService Windows runtime path', () => {
  // #52542: resolving the path verifies the relocated daemon host, so skip it when nothing is installed.
  it('does not resolve the runtime path when no managed script is installed', async () => {
    const service = new AntigravityHookService()
    const provider = vi.fn(async () => 'C:\\relocated\\Orca.exe')
    service.setWindowsRuntimePathProvider(provider)

    await service.refreshManagedScripts()

    expect(provider).not.toHaveBeenCalled()
  })

  it('writes the resolved runtime path into an installed managed script', async () => {
    mkdirSync(join(home.dir, '.orca', 'agent-hooks'), { recursive: true })
    writeFileSync(scriptPath(), '@echo off\r\n')
    const service = new AntigravityHookService()
    service.setWindowsRuntimePathProvider(async () => 'C:\\relocated\\Orca.exe')

    await service.refreshManagedScripts()

    expect(readFileSync(scriptPath(), 'utf8')).toContain(
      'set "ORCA_AGENT_HOOK_NODE=C:\\relocated\\Orca.exe"'
    )
  })

  it.each(['refresh', 'install'] as const)(
    'backs up a customized Windows hook wrapper before %s replaces it',
    async (operation) => {
      const hookDir = join(home.dir, '.orca', 'agent-hooks')
      mkdirSync(hookDir, { recursive: true })
      writeFileSync(scriptPath(), '@echo off\r\n')
      const wrapperName = 'antigravity-pre-invocation.cmd'
      const wrapperPath = join(hookDir, wrapperName)
      writeFileSync(wrapperPath, '@echo off\r\nrem my customization\r\n')
      const service = new AntigravityHookService()
      service.setWindowsRuntimePathProvider(async () => 'C:\\relocated\\Orca.exe')

      if (operation === 'refresh') {
        await service.refreshManagedScripts()
        await service.refreshManagedScripts()
      } else {
        await service.install()
        await service.install()
      }

      const backups = readdirSync(hookDir).filter((name) => name.startsWith(`${wrapperName}.bak-`))
      expect(backups).toHaveLength(1)
      expect(readFileSync(join(hookDir, backups[0]), 'utf8')).toBe(
        '@echo off\r\nrem my customization\r\n'
      )
      expect(readFileSync(wrapperPath, 'utf8')).not.toContain('rem my customization')
    }
  )

  // A disable that lands while the runtime path resolves must not be undone by the install's write.
  it('does not write hooks.json when hooks are disabled while the runtime path resolves', async () => {
    const service = new AntigravityHookService()
    let enabled = true
    service.setWindowsRuntimePathProvider(async () => {
      enabled = false
      return 'C:\\relocated\\Orca.exe'
    })

    await service.install({ shouldContinue: () => enabled })

    expect(existsSync(join(home.dir, '.gemini', 'config', 'hooks.json'))).toBe(false)
  })

  it('writes hooks.json when hooks stay enabled', async () => {
    const service = new AntigravityHookService()
    service.setWindowsRuntimePathProvider(async () => 'C:\\relocated\\Orca.exe')

    await service.install({ shouldContinue: () => true })

    expect(existsSync(join(home.dir, '.gemini', 'config', 'hooks.json'))).toBe(true)
  })
})
