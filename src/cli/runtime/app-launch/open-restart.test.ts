import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RuntimeClient } from '../client'
import { RuntimeClientError } from '../connection/types'
import { CORE_HANDLERS } from '../commands/cli-lifecycle-handlers'
import type * as ClientLazyLoaders from '../client-lazy-loaders'
import type * as PackagedCliInterpreter from './packaged-cli-interpreter'

const events = vi.hoisted((): string[] => [])
const packaged = vi.hoisted(() => ({ replace: null as null | (() => never) }))

vi.mock('./packaged-cli-interpreter', async (importOriginal) => ({
  ...(await importOriginal<typeof PackagedCliInterpreter>()),
  reenterPackagedElectron: () => packaged.replace?.()
}))
vi.mock('../client-lazy-loaders', async (importOriginal) => ({
  ...(await importOriginal<typeof ClientLazyLoaders>()),
  loadOpenLocalOrca: async () => async (readStatus: () => Promise<unknown>) => readStatus()
}))

const running = (pid: number) => ({
  id: 'status',
  ok: true as const,
  result: {
    target: { kind: 'local' as const },
    app: { running: true, pid },
    runtime: { state: 'ready' as const, reachable: true, runtimeId: `runtime-${pid}` },
    graph: { state: 'ready' as const }
  },
  _meta: { runtimeId: `runtime-${pid}` }
})

function openRestart(): Promise<void> {
  const client = new RuntimeClient('/tmp/orca-open-restart-test', 1000, null, null)
  return Promise.resolve(
    CORE_HANDLERS.open({
      flags: new Map([['restart', true]]),
      client,
      cwd: '/',
      json: true
    } as never)
  )
}

describe('orca open --restart', () => {
  let pid = 1

  beforeEach(() => {
    pid = 1
    events.length = 0
    packaged.replace = null
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(RuntimeClient.prototype, 'getCliStatus').mockImplementation(async () => running(pid))
    vi.spyOn(RuntimeClient.prototype, 'call').mockImplementation(async (method) => {
      events.push(method)
      pid += 1
      return { id: 'r', ok: true, result: { restarting: true }, _meta: { runtimeId: 'r' } } as never
    })
  })

  it('restarts once when the packaged CLI replaces itself with Electron', async () => {
    const replaced = new Error('process replaced')
    let replacement: Promise<void> | undefined
    // execve runs the same argv again, without the re-entry variable, and never returns.
    packaged.replace = () => {
      packaged.replace = null
      events.push('reenter')
      replacement = openRestart()
      throw replaced
    }
    await expect(openRestart()).rejects.toBe(replaced)
    await replacement
    expect(events).toEqual(['reenter', 'desktop.restartApp'])
  })

  it('does not treat a dropped status connection as an absent app', async () => {
    const dropped = new RuntimeClientError('runtime_unavailable', 'Orca closed the connection.')
    vi.mocked(RuntimeClient.prototype.getCliStatus).mockRejectedValueOnce(dropped)
    await expect(openRestart()).rejects.toBe(dropped)
    expect(events).toEqual([])
  })
})
