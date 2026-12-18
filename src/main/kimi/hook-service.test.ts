import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { homedirMock } = vi.hoisted(() => ({ homedirMock: vi.fn<() => string>() }))

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof NodeOs>('node:os')
  return { ...actual, homedir: homedirMock }
})

import { kimiHookService } from './hook-service'
import { buildManagedKimiHooksBlock } from './kimi-hook-config-toml'
import { localDiskSftp } from '../agent-hooks/installation/remote/local-disk-sftp.test-fixture'

// #49505: a re-serialized config holds Topo's hooks as an inline array.
describe('Kimi hook config ownership', () => {
  let home: string
  let configPath: string
  let command: string
  let inline: string

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'topo-kimi-hooks-'))
    mkdirSync(join(home, '.kimi-code'))
    configPath = join(home, '.kimi-code', 'config.toml')
    homedirMock.mockReturnValue(home)
    vi.stubEnv('KIMI_CODE_HOME', '')
    // Forward slashes keep Windows temp paths free of TOML escape sequences.
    command = `sh '${home.replaceAll('\\', '/')}/.topo/agent-hooks/kimi-hook.sh'`
    inline = `default_model = "k"\nhooks = [{ event = "Stop", command = "${command}" }]\n`
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(home, { recursive: true, force: true })
  })

  it('writes nothing beside an inline array, locally or remotely', async () => {
    writeFileSync(configPath, inline)
    expect(kimiHookService.install().state).toBe('error')
    expect((await kimiHookService.installRemote(localDiskSftp(), home)).state).toBe('error')
    expect(readFileSync(configPath, 'utf-8')).toBe(inline)
    expect(existsSync(join(home, '.topo'))).toBe(false)
  })

  it('leaves hidden blocks untouched until their TOML boundary is known', async () => {
    const ambiguous = `notes = """\n${buildManagedKimiHooksBlock(command)}\n`
    writeFileSync(configPath, ambiguous)
    expect(kimiHookService.getStatus().state).toBe('error')
    expect(kimiHookService.remove().state).toBe('error')
    expect(kimiHookService.install().state).toBe('error')
    expect((await kimiHookService.installRemote(localDiskSftp(), home)).state).toBe('error')
    expect(readFileSync(configPath, 'utf-8')).toBe(ambiguous)
    expect(existsSync(join(home, '.topo'))).toBe(false)
  })

  it('keeps reporting a managed command when the table cannot be safely rewritten', async () => {
    const hook = `[[hooks]]\nevent = "Stop"\ncommand = "${command}"\n`
    for (const text of [
      `${hook}matcher = """\n[a-z]*\n"""\n`,
      `${buildManagedKimiHooksBlock(command)}\n[settings]\nnotes = """\n`
    ]) {
      writeFileSync(configPath, text)
      const retained = { state: 'error', managedHooksPresent: true }
      expect(kimiHookService.getStatus()).toMatchObject(retained)
      expect(kimiHookService.remove()).toMatchObject(retained)
      expect(kimiHookService.install()).toMatchObject(retained)
      expect(await kimiHookService.installRemote(localDiskSftp(), home)).toMatchObject(retained)
      expect(readFileSync(configPath, 'utf-8')).toBe(text)
    }
  })

  it('drops the block an older install appended, locally and remotely', async () => {
    const broken = `${inline}\n${buildManagedKimiHooksBlock(command)}\n`
    writeFileSync(configPath, broken)
    expect(kimiHookService.install().state).toBe('error')
    expect(readFileSync(configPath, 'utf-8')).toBe(inline)
    writeFileSync(configPath, broken)
    expect((await kimiHookService.installRemote(localDiskSftp(), home)).state).toBe('error')
    expect(readFileSync(configPath, 'utf-8')).toBe(inline)
  })
})
