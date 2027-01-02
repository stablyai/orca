// #46567: an idle-stopped WSL host boots once for its user's calls; a poll never boots or waits.
import '#shared/remote-runtime/host-store/environment-store-worker-test-fixture'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { addWslHostEnvironment } from '#shared/remote-runtime/host-store/runtime-environment-wsl-host-store'
import { encodePairingOffer } from '#shared/remote-runtime/pairing/pairing'
import { callFromWindow } from '../../runtime/environments/connectivity/runtime-environment-window-call'
import { adoptWslHostsGate } from './wsl-host-gate'
import type { WslHostService } from './wsl-host-service'
import { setWslHostService } from './wsl-host-service-instance'
import {
  ensureWslHostForRuntimeCall,
  type WslHostRuntimeCallPort
} from './connecting/wsl-host-runtime-call'
import {
  isWslHostIdleStopped,
  noteWslHostIdleStop,
  withWslHostIdleStop
} from './wsl-host-idle-stop'
import type { WslOrcadConnection } from '../orcad/connection/wsl-orcad-connection-types'

const DISTRO = 'Ubuntu'
const ENVIRONMENT_ID = 'wsl:ubuntu'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the wake reads no field of it
const connection = {} as WslOrcadConnection

function portFor(connects: { count: number }, booted: Promise<void>) {
  return (call: Pick<WslHostRuntimeCallPort, 'wake' | 'background'>): WslHostRuntimeCallPort =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields an idle-stop wake reads
    ({
      record: { environmentId: ENVIRONMENT_ID, distro: DISTRO },
      connector: {
        reachability: async () => 'unreachable',
        connect: async () => {
          connects.count += 1
          await booted
          // The woken server's ready report is what ends the idle stop.
          withWslHostIdleStop(DISTRO, null, { state: 'ready', census: null })
          return connection
        }
      },
      deps: { hasServerFiles: () => true, userDataPath: () => '/tmp' },
      removing: new Set<string>(),
      parked: new Set<string>(),
      ...call
    }) as unknown as WslHostRuntimeCallPort
}

const dirs: string[] = []
afterEach(() => {
  setWslHostService(null)
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
})

describe('waking a WSL host Orca stopped idle', () => {
  it('boots once for concurrent user calls, lets plain calls wait on it, refuses polls', async () => {
    noteWslHostIdleStop(ENVIRONMENT_ID)
    // Liveness saw the old orcad exit, so the wake needn't wait for it.
    withWslHostIdleStop(DISTRO, null, { state: 'idle', terminals: 'unverifiable' })
    const connects = { count: 0 }
    const boot = Promise.withResolvers<void>()
    const port = portFor(connects, boot.promise)

    const first = ensureWslHostForRuntimeCall(ENVIRONMENT_ID, port({ wake: true }))
    const second = ensureWslHostForRuntimeCall(ENVIRONMENT_ID, port({ wake: true }))
    await vi.waitFor(() => expect(connects.count).toBe(1))
    const plain = ensureWslHostForRuntimeCall(ENVIRONMENT_ID, port({}))
    await expect(
      ensureWslHostForRuntimeCall(ENVIRONMENT_ID, port({ background: true }))
    ).rejects.toThrow('stopped while idle')

    boot.resolve()
    await Promise.all([first, second, plain])
    expect(connects.count).toBe(1)
    expect(isWslHostIdleStopped(ENVIRONMENT_ID)).toBe(false)
  })

  it("tells a call that only joined a failed wake that the host is still idle, not the wake's error", async () => {
    noteWslHostIdleStop(ENVIRONMENT_ID)
    withWslHostIdleStop(DISTRO, null, { state: 'idle', terminals: 'unverifiable' })
    const connects = { count: 0 }
    const boot = Promise.withResolvers<void>()
    const port = portFor(connects, boot.promise)
    const click = ensureWslHostForRuntimeCall(ENVIRONMENT_ID, port({ wake: true }))
    await vi.waitFor(() => expect(connects.count).toBe(1))
    const joined = ensureWslHostForRuntimeCall(ENVIRONMENT_ID, port({}))

    boot.reject(new Error('distro start failed'))
    const [clicked, waited] = await Promise.allSettled([click, joined])
    expect(clicked).toMatchObject({ reason: { code: 'remote_runtime_unavailable' } })
    expect(waited).toMatchObject({ reason: { code: 'runtime_idle_stopped' } })
    expect(connects.count).toBe(1)
  })

  it('never boots for a call without the user behind it', async () => {
    noteWslHostIdleStop(ENVIRONMENT_ID)
    const connects = { count: 0 }
    const port = portFor(connects, Promise.resolve())
    await expect(ensureWslHostForRuntimeCall(ENVIRONMENT_ID, port({}))).rejects.toThrow(
      'stopped while idle'
    )
    expect(connects.count).toBe(0)
    expect(isWslHostIdleStopped(ENVIRONMENT_ID)).toBe(true)
  })
  it("tells a window's call that the host stopped idle by its code", async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-idle-stop-call-'))
    dirs.push(userDataPath)
    await addWslHostEnvironment(userDataPath, {
      id: ENVIRONMENT_ID,
      name: DISTRO,
      pairingCode: encodePairingOffer({
        v: 2,
        endpoint: 'ws://127.0.0.1:9/runtime',
        publicKeyB64: Buffer.alloc(32, 1).toString('base64'),
        deviceToken: 'token'
      }),
      record: { kind: 'wsl', distro: DISTRO, localPort: 9, remotePort: 9 }
    })
    adoptWslHostsGate({ state: 'serve-only', policy: null, movedProjects: 'keep' })
    // The stop the test before left standing would keep its own answer.
    withWslHostIdleStop(DISTRO, null, { state: 'ready', census: null })
    noteWslHostIdleStop(ENVIRONMENT_ID, true)
    const connects = { count: 0 }
    const port = portFor(connects, Promise.resolve())
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a runtime call uses only these.
    setWslHostService({
      onStatusesChanged: () => () => {},
      ensureForRuntimeCall: (id: string, _visible: unknown, wake: boolean, background: boolean) =>
        ensureWslHostForRuntimeCall(id, port({ wake, background }))
    } as unknown as WslHostService)

    // A window asks for the status before its first call; that read must not dial the stopped server.
    for (const method of ['status.get', 'layout.apply']) {
      const args = { selector: ENVIRONMENT_ID, method, params: {} }
      await expect(callFromWindow(() => userDataPath, undefined, args)).resolves.toMatchObject({
        ok: false,
        error: { code: 'runtime_idle_stopped', data: { terminalsGone: true } }
      })
    }
    expect(connects.count).toBe(0)
  })
})
