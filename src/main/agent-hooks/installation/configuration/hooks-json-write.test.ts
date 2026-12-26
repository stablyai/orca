import * as nodeFs from 'node:fs'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import type * as NodeOs from 'node:os'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { eventSchemas } from '../../../../shared/telemetry/telemetry-event-registry'
import { commandCodeHookService } from '../../../command-code/hook-service'
import { cursorHookService } from '../../../cursor/hook-service'
import { geminiHookService } from '../../../gemini/hook-service'
import { recordManagedHookInstallFailure } from '../install-telemetry'
import { writeHooksJson } from './hooks-json-write'

const realFs: {
  mkdirSync: typeof nodeFs.mkdirSync | null
  writeFileSync: typeof nodeFs.writeFileSync | null
  copyFileSync: typeof nodeFs.copyFileSync | null
  renameSync: typeof nodeFs.renameSync | null
} = vi.hoisted(() => ({
  mkdirSync: null,
  writeFileSync: null,
  copyFileSync: null,
  renameSync: null
}))
const trackMock = vi.hoisted(() => vi.fn())

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof nodeFs>()
  realFs.mkdirSync = fs.mkdirSync
  realFs.writeFileSync = fs.writeFileSync
  realFs.copyFileSync = fs.copyFileSync
  realFs.renameSync = fs.renameSync
  return {
    ...fs,
    mkdirSync: vi.fn(fs.mkdirSync),
    writeFileSync: vi.fn(fs.writeFileSync),
    copyFileSync: vi.fn(fs.copyFileSync),
    renameSync: vi.fn(fs.renameSync)
  }
})

vi.mock('../../../telemetry/client', () => ({
  track: trackMock
}))

vi.mock('node:os', async (original) => ({
  ...(await original<typeof NodeOs>()),
  homedir: vi.fn<() => string>()
}))

describe.each([
  { name: 'Cursor', service: cursorHookService },
  { name: 'Gemini', service: geminiHookService },
  { name: 'Command Code', service: commandCodeHookService }
])('$name JSON hook removal', ({ service }) => {
  beforeEach(() => {
    const home = mkdtempSync(join(tmpdir(), 'hook-removal-'))
    vi.mocked(homedir).mockReturnValue(home)
    return () => rmSync(home, { recursive: true, force: true })
  })

  it('preserves unrelated config bytes and the previous backup', () => {
    const { configPath } = service.getStatus()
    mkdirSync(dirname(configPath), { recursive: true })
    const user = '{"hooks":{"custom":[]},"theme":"dark"}'
    writeFileSync(configPath, user)
    writeFileSync(`${configPath}.bak`, 'prior')
    service.remove()
    expect(readFileSync(configPath, 'utf8')).toBe(user)
    expect(readFileSync(`${configPath}.bak`, 'utf8')).toBe('prior')
  })

  it('restores user settings after a crash blanks the first install', () => {
    const { configPath } = service.getStatus()
    mkdirSync(dirname(configPath), { recursive: true })
    const user = { theme: 'dark', hooks: { custom: [{ command: 'echo user' }] } }
    writeFileSync(configPath, JSON.stringify(user))
    expect(service.install().state).toBe('installed')
    writeFileSync(configPath, Buffer.alloc(readFileSync(configPath).length))

    service.remove()
    expect(JSON.parse(readFileSync(configPath, 'utf8'))).toEqual(user)
    expect(readFileSync(`${configPath}.bak`, 'utf8')).toBe(JSON.stringify(user))
  })

  it('backs up removed hooks and does not recreate the config after a move', () => {
    const { configPath, state } = service.install()
    expect(state).toBe('installed')
    const installed = readFileSync(configPath, 'utf8')
    service.remove()
    expect(JSON.parse(readFileSync(configPath, 'utf8')).hooks).toEqual({})
    renameSync(configPath, `${configPath}.moved`)
    service.remove()
    expect(existsSync(configPath)).toBe(false)
    expect(readFileSync(`${configPath}.bak`, 'utf8')).toBe(installed)
  })
})

describe('hook install failure step telemetry', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'hooks-json-step-'))
    trackMock.mockReset()
  })

  afterEach(() => {
    vi.mocked(nodeFs.mkdirSync).mockImplementation(realFs.mkdirSync!)
    vi.mocked(nodeFs.writeFileSync).mockImplementation(realFs.writeFileSync!)
    vi.mocked(nodeFs.copyFileSync).mockImplementation(realFs.copyFileSync!)
    vi.mocked(nodeFs.renameSync).mockImplementation(realFs.renameSync!)
    rmSync(dir, { recursive: true, force: true })
  })

  it('records the real refused write step for folder, temp, backup, and replace without altering the error', () => {
    const cases = [
      {
        step: 'folder',
        code: 'EPERM',
        setup: () => {
          const target = join(dir, 'folder', 'settings.json')
          const thrown = Object.assign(new Error('mkdir refused'), {
            code: 'EPERM',
            path: dirname(target)
          })
          vi.mocked(nodeFs.mkdirSync).mockImplementationOnce(() => {
            throw thrown
          })
          return { target, thrown, expectedPath: dirname(target) }
        }
      },
      {
        step: 'temp',
        code: 'EPERM',
        setup: () => {
          const target = join(dir, 'temp', 'settings.json')
          const thrown = Object.assign(new Error('temp write refused'), {
            code: 'EPERM',
            path: join(dirname(target), '.tmp')
          })
          vi.mocked(nodeFs.writeFileSync).mockImplementation((file, data, options) => {
            if (typeof file === 'string' && file.endsWith('.tmp')) {
              throw thrown
            }
            return realFs.writeFileSync!(file, data, options)
          })
          return { target, thrown, expectedPath: target }
        }
      },
      {
        step: 'backup',
        code: 'EACCES',
        setup: () => {
          const target = join(dir, 'backup', 'settings.json')
          realFs.mkdirSync!(dirname(target), { recursive: true })
          realFs.writeFileSync!(target, '{"hooks":{}}\n')
          const thrown = Object.assign(new Error('backup copy refused'), { code: 'EACCES' })
          vi.mocked(nodeFs.copyFileSync).mockImplementation(() => {
            throw thrown
          })
          return { target, thrown, expectedPath: target }
        }
      },
      {
        step: 'replace',
        code: 'EBUSY',
        setup: () => {
          const target = join(dir, 'replace', 'settings.json')
          realFs.mkdirSync!(dirname(target), { recursive: true })
          realFs.writeFileSync!(target, '{"hooks":{}}\n')
          const thrown = Object.assign(new Error('replace rename refused'), { code: 'EBUSY' })
          vi.mocked(nodeFs.renameSync).mockImplementation((from, to) => {
            if (to === target) {
              throw thrown
            }
            return realFs.renameSync!(from, to)
          })
          return { target, thrown, expectedPath: target }
        }
      }
    ] as const

    for (const { step, code, setup } of cases) {
      vi.mocked(nodeFs.mkdirSync).mockImplementation(realFs.mkdirSync!)
      vi.mocked(nodeFs.writeFileSync).mockImplementation(realFs.writeFileSync!)
      vi.mocked(nodeFs.copyFileSync).mockImplementation(realFs.copyFileSync!)
      vi.mocked(nodeFs.renameSync).mockImplementation(realFs.renameSync!)
      trackMock.mockClear()

      const { target, thrown, expectedPath } = setup()
      let caught: unknown
      try {
        writeHooksJson(target, { hooks: { Stop: [] } })
      } catch (error) {
        caught = error
      }

      expect(caught).toBe(thrown)
      expect(caught).toBeInstanceOf(Error)
      expect((caught as NodeJS.ErrnoException).message).toBe(thrown.message)
      expect((caught as NodeJS.ErrnoException).code).toBe(code)
      expect((caught as NodeJS.ErrnoException).path).toBe(expectedPath)

      recordManagedHookInstallFailure('claude', caught)
      expect(trackMock).toHaveBeenCalledWith('agent_hook_install_failed', {
        agent: 'claude',
        error_message: code,
        step
      })
    }
  })

  it('records unknown for an untagged error without leaking paths or messages', () => {
    const error = Object.assign(
      new Error('EACCES: open C:\\Users\\alice\\.claude\\settings.json'),
      {
        code: 'EACCES'
      }
    )
    recordManagedHookInstallFailure('claude', error)
    expect(trackMock).toHaveBeenCalledWith('agent_hook_install_failed', {
      agent: 'claude',
      error_message: 'EACCES',
      step: 'unknown'
    })
  })

  it('accepts agent_hook_install_failed with and without step and rejects unlisted steps', () => {
    const schema = eventSchemas.agent_hook_install_failed
    expect(schema.safeParse({ agent: 'claude', error_message: 'EPERM' }).success).toBe(true)
    for (const step of ['folder', 'temp', 'backup', 'replace', 'unknown']) {
      expect(schema.safeParse({ agent: 'claude', error_message: 'EPERM', step }).success).toBe(true)
    }
    for (const step of ['other', 'read_only', '']) {
      expect(schema.safeParse({ agent: 'claude', error_message: 'EPERM', step }).success).toBe(
        false
      )
    }
  })
})
