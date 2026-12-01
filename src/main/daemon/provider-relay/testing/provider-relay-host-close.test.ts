import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it } from 'vitest'
import type { ManagedProviderProcess } from '../../../provider-process/managed-provider-process'
import type { ProviderProcessCloseResult } from '../../../provider-process/provider-process-close'
import { keptProviderRelayOutstanding } from '../../../provider-relay/provider-relay-launch-inventory'
import { ProviderRelayHost } from '../provider-relay-host'

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

function fakeManagedProcess(
  nextCloseResult: () => ProviderProcessCloseResult
): ManagedProviderProcess {
  const child = Object.assign(new EventEmitter(), {
    pid: 42_420,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    ready: Promise.resolve()
  })
  const exitListeners: ((exit: { code: number | null; signal: NodeJS.Signals | null }) => void)[] =
    []
  let exited = false
  let lastCloseResult: ProviderProcessCloseResult | null = null
  let exitStatus: { code: number | null; signal: NodeJS.Signals | null } | null = null
  let resolveExit = (): void => {}
  const exitPromise = new Promise<void>((resolve) => {
    resolveExit = resolve
  })
  const managed = {
    child,
    supervised: false,
    processless: false,
    get rootVerdict() {
      return exited ? 'exited' : 'live'
    },
    get rootExitObserved() {
      return exited
    },
    get lastCloseResult() {
      return lastCloseResult
    },
    get exitStatus() {
      return exitStatus
    },
    exitPromise,
    executableMissing: false,
    spawnAbsence: null,
    stderrTail: () => '',
    onExit: (listener: (exit: { code: number | null; signal: NodeJS.Signals | null }) => void) => {
      exitListeners.push(listener)
    },
    terminateTree: async () => ({ root: 'exited', tree: 'exited' }),
    close: async () => {
      const result = nextCloseResult()
      lastCloseResult = result
      if (result.root === 'exited' && !exited) {
        exited = true
        exitStatus = { code: 0, signal: null }
        for (const listener of exitListeners) {
          listener(exitStatus)
        }
        resolveExit()
      }
      return result
    },
    closeWriter: async () => nextCloseResult()
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ProviderRelay uses only these ManagedProviderProcess members.
  return managed as unknown as ManagedProviderProcess
}

describe('ProviderRelayHost.close', () => {
  it('keeps the relay registered and returns false until both root and descendant tree are proven exited', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-relay-host-close-'))
    tempDirs.push(dir)

    const closeResults: ProviderProcessCloseResult[] = [
      { root: 'exited', tree: 'live' },
      { root: 'exited', tree: 'unverifiable' },
      { root: 'exited', tree: 'exited' }
    ]
    const host = new ProviderRelayHost({
      runtimeDir: dir,
      appVersion: '1.0.0',
      entryPath: null,
      platform: 'linux',
      acceptsWork: () => true,
      onLiveCountChanged: () => {},
      log: () => {},
      prepareDirectory: async () => ({
        directory: dir,
        spawn: () =>
          fakeManagedProcess(() => closeResults.shift() ?? { root: 'exited', tree: 'exited' }),
        reaper: () => ({
          capture: async () => {},
          reap: async () => 'exited',
          treeVerdict: 'exited',
          forcedReapAttempted: false
        })
      })
    })

    const spawned = await host.spawn(
      {
        command: '/usr/bin/codex',
        args: ['app-server'],
        cwd: dir,
        env: {},
        ownerExecutable: '/usr/local/bin/orca-provider-exec'
      },
      'chat-tree-proof',
      undefined,
      'codex-app-server'
    )
    expect('relayId' in spawned).toBe(true)
    if (!('relayId' in spawned)) {
      return
    }
    const { relayId } = spawned

    // Attempt 1: root exited, descendant tree still live -> must fail closed and keep relay registered.
    await expect(host.close(relayId, undefined)).resolves.toBe(false)
    const afterLive = host.list([relayId]).relays
    expect(afterLive).toHaveLength(1)
    expect(afterLive[0].exit).not.toBeNull()
    expect(afterLive[0].treeCloseUnproven).toBe(true)
    expect(keptProviderRelayOutstanding(afterLive[0])).toBe(true)

    // Attempt 2: root exited, descendant tree unverifiable -> must still fail closed and keep relay registered.
    await expect(host.close(relayId, undefined)).resolves.toBe(false)
    expect(host.list([relayId]).relays).toHaveLength(1)

    // Attempt 3: root exited and descendant tree proven exited -> removes relay and returns true.
    await expect(host.close(relayId, undefined)).resolves.toBe(true)
    expect(host.list([relayId]).relays).toHaveLength(0)

    await host.dispose()
  })

  it('removes a relay whose root had already exited before any close was attempted', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-relay-host-close-dead-'))
    tempDirs.push(dir)

    let triggerExit = (): void => {}
    const host = new ProviderRelayHost({
      runtimeDir: dir,
      appVersion: '1.0.0',
      entryPath: null,
      platform: 'linux',
      acceptsWork: () => true,
      onLiveCountChanged: () => {},
      log: () => {},
      prepareDirectory: async () => ({
        directory: dir,
        spawn: () => {
          const proc = fakeManagedProcess(() => ({ root: 'exited', tree: 'unverifiable' }))
          const origOnExit = proc.onExit.bind(proc)
          const listeners: Parameters<ManagedProviderProcess['onExit']>[0][] = []
          proc.onExit = (listener) => {
            listeners.push(listener)
            origOnExit(listener)
          }
          triggerExit = () => {
            for (const listener of listeners) {
              listener({ code: 137, signal: null, processless: false })
            }
          }
          return proc
        },
        reaper: () => ({
          capture: async () => {},
          reap: async () => 'unverifiable',
          treeVerdict: 'unverifiable',
          forcedReapAttempted: false
        })
      })
    })

    const spawned = await host.spawn(
      {
        command: '/usr/bin/codex',
        args: ['app-server'],
        cwd: dir,
        env: {},
        ownerExecutable: '/usr/local/bin/orca-provider-exec'
      },
      'chat-already-dead',
      undefined,
      'codex-app-server'
    )
    expect('relayId' in spawned).toBe(true)
    if (!('relayId' in spawned)) {
      return
    }
    triggerExit()
    await expect(host.close(spawned.relayId, undefined)).resolves.toBe(true)
    expect(host.list([spawned.relayId]).relays).toHaveLength(0)
    await host.dispose()
  })
})
