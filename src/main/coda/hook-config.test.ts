import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as NodeOs from 'node:os'
import * as fsPromises from 'node:fs/promises'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyCodaManagedHooks, parseCodaHooksTable, removeCodaManagedHooks } from './hook-config'
import { codaHookService } from './hook-service'
import { localDiskSftp } from '../agent-hooks/installation/remote/local-disk-sftp.test-fixture'

const { homedirMock } = vi.hoisted(() => ({ homedirMock: vi.fn<() => string>() }))

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof NodeOs>('node:os')
  return { ...actual, homedir: homedirMock }
})

const managedCommand = 'node /home/alice/.orca/agent-hooks/coda-hook.sh'
const userCommand = 'notify-send user-hook'

describe('parseCodaHooksTable', () => {
  it('omits only the malformed event and keeps the valid ones', () => {
    const content = JSON.stringify({
      hooks: {
        SessionStart: [{ hooks: [{ command: userCommand }] }],
        UserPromptSubmit: [{ hooks: null }]
      }
    })
    expect(parseCodaHooksTable(content)).toEqual({
      SessionStart: [{ hooks: [{ command: userCommand }] }]
    })
  })
})

describe('applyCodaManagedHooks', () => {
  it('keeps user handlers alongside the managed entry', () => {
    const content = JSON.stringify({
      hooks: { SessionStart: [{ hooks: [{ command: userCommand }] }] }
    })
    const result = applyCodaManagedHooks(content, ['SessionStart'], managedCommand)
    const table = parseCodaHooksTable(result.content)
    expect(
      table?.SessionStart?.map((group) => group.hooks.map((handler) => handlerCommand(handler)))
    ).toEqual([[userCommand], [managedCommand]])
    expect(result.userOwnedEvents).toEqual(['SessionStart'])
  })

  it('leaves a malformed event untouched instead of deleting its valid user hooks', () => {
    const userGroup = { hooks: [{ command: userCommand }] }
    const content = JSON.stringify({
      hooks: {
        SessionStart: [userGroup, { hooks: null }]
      }
    })
    const result = applyCodaManagedHooks(content, ['SessionStart'], managedCommand)
    expect(JSON.parse(result.content).hooks.SessionStart).toEqual([userGroup, { hooks: null }])
    expect(result.userOwnedEvents).toEqual([])
  })

  it('adds the managed entry to an event the file does not mention', () => {
    const content = JSON.stringify({ hooks: {} })
    const result = applyCodaManagedHooks(content, ['SessionStart'], managedCommand)
    expect(parseCodaHooksTable(result.content)?.SessionStart?.[0]?.hooks).toEqual([
      { command: managedCommand }
    ])
  })
})

describe('removeCodaManagedHooks', () => {
  it('drops only the managed handler and reports the change', () => {
    const content = JSON.stringify({
      hooks: { SessionStart: [{ hooks: [{ command: userCommand }, { command: managedCommand }] }] }
    })
    const result = removeCodaManagedHooks(content)
    expect(JSON.parse(result.content).hooks.SessionStart[0].hooks).toEqual([
      { command: userCommand }
    ])
    expect(result.changed).toBe(true)
  })

  it('skips a malformed event without reporting a change', () => {
    const content = JSON.stringify({ hooks: { SessionStart: [{ hooks: null }] } })
    expect(removeCodaManagedHooks(content)).toEqual({ content: expect.any(String), changed: false })
  })
})

describe('codaHookService.installRemote', () => {
  let home: string

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'orca-coda-hooks-'))
    mkdirSync(join(home, '.coda'), { recursive: true })
    homedirMock.mockReturnValue(home)
  })

  afterEach(() => {
    rmSync(home, { recursive: true, force: true })
  })

  it('reports partial when a malformed event is skipped instead of installed', async () => {
    const remoteConfigPath = join(home, '.coda', 'settings.json')
    const userGroup = { hooks: [{ command: userCommand }] }
    writeFileSync(
      remoteConfigPath,
      JSON.stringify({
        hooks: {
          SessionStart: [userGroup, { hooks: null }]
        }
      })
    )

    const status = await codaHookService.installRemote(localDiskSftp(), home)

    expect(status.state).toBe('partial')
    expect(status.detail).toContain('Malformed events skipped: SessionStart')
    // The malformed event is preserved verbatim; the valid user group keeps its handler.
    const saved = JSON.parse(readFileSync(remoteConfigPath, 'utf-8'))
    expect(saved.hooks.SessionStart).toEqual([userGroup, { hooks: null }])
  })

  it('reports installed when no event is skipped or user-owned', async () => {
    const remoteConfigPath = join(home, '.coda', 'settings.json')
    writeFileSync(remoteConfigPath, JSON.stringify({ theme: 'dark' }))

    const status = await codaHookService.installRemote(localDiskSftp(), home)

    expect(status.state).toBe('installed')
    expect(status.detail).toBeNull()
  })

  it(
    'keeps a 0600 settings.json at 0600 after install',
    { skip: process.platform === 'win32' },
    async () => {
      const remoteConfigPath = join(home, '.coda', 'settings.json')
      writeFileSync(remoteConfigPath, JSON.stringify({ theme: 'dark' }), { mode: 0o600 })

      await codaHookService.installRemote(localDiskSftp(), home)

      expect((statSync(remoteConfigPath).mode & 0o777) === 0o600).toBe(true)
    }
  )
})

describe('codaHookService.install (local)', () => {
  let home: string
  let previousCodaHome: string | undefined

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'orca-coda-hooks-'))
    mkdirSync(join(home, '.coda'), { recursive: true })
    homedirMock.mockReturnValue(home)
    previousCodaHome = process.env.CODA_HOME
    process.env.CODA_HOME = join(home, '.coda')
  })

  afterEach(() => {
    if (previousCodaHome === undefined) {
      delete process.env.CODA_HOME
    } else {
      process.env.CODA_HOME = previousCodaHome
    }
    rmSync(home, { recursive: true, force: true })
  })

  it(
    'keeps a 0600 settings.json at 0600 after local install under umask 022',
    { skip: process.platform === 'win32' },
    async () => {
      const configPath = join(home, '.coda', 'settings.json')
      writeFileSync(configPath, JSON.stringify({ theme: 'dark' }), { mode: 0o600 })
      const previousUmask = process.umask(0o022)
      try {
        const status = await codaHookService.install()
        expect(status.state).toBe('installed')
      } finally {
        process.umask(previousUmask)
      }
      expect((statSync(configPath).mode & 0o777) === 0o600).toBe(true)
    }
  )

  it('installs into an absent settings.json as a fresh install', async () => {
    const configPath = join(home, '.coda', 'settings.json')
    const status = await codaHookService.install()
    expect(status.state).toBe('installed')
    const parsed = JSON.parse(readFileSync(configPath, 'utf-8')) as {
      hooks?: Record<string, unknown>
    }
    expect(Object.keys(parsed.hooks ?? {}).length).toBeGreaterThan(0)
  })

  it('errors on a present but empty settings.json instead of overwriting it', async () => {
    const configPath = join(home, '.coda', 'settings.json')
    writeFileSync(configPath, '', { mode: 0o600 })
    const status = await codaHookService.install()
    expect(status.state).toBe('error')
    expect(readFileSync(configPath, 'utf-8')).toBe('')
  })

  it('propagates a non-ENOENT read failure instead of treating it as an absent file', async () => {
    const configPath = join(home, '.coda', 'settings.json')
    writeFileSync(configPath, '{}', { mode: 0o600 })
    const readError = Object.assign(new Error('denied'), { code: 'EACCES' })
    const readFileSpy = vi.spyOn(fsPromises, 'readFile').mockRejectedValueOnce(readError)
    try {
      const status = await codaHookService.install()
      expect(status.state).toBe('error')
      expect(readFileSync(configPath, 'utf-8')).toBe('{}')
    } finally {
      readFileSpy.mockRestore()
    }
  })
})

function handlerCommand(handler: unknown): string {
  if (typeof handler === 'string') {
    return handler
  }
  if (typeof handler === 'object' && handler !== null && 'command' in handler) {
    const command: unknown = handler.command
    if (typeof command === 'string') {
      return command
    }
  }
  throw new Error(`fixture handler has no string command: ${JSON.stringify(handler)}`)
}
