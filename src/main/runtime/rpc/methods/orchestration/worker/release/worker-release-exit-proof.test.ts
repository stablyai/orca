import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const newerDaemonHold = vi.hoisted(() => ({ held: false }))
vi.mock(
  '../../../../../../daemon/providers/routing/daemon-newer-protocol-hold',
  async (original) => ({
    ...(await original<Record<string, unknown>>()),
    isHoldingForNewerProtocolDaemon: () => newerDaemonHold.held
  })
)
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import '../../../../../orchestration/db/contract-constants'
import '../../../../../orchestration/db/messages/mailbox-routing-page'
import '../../../../../orchestration/db/dispatch-row-writer'
import '../../../../../orchestration/db/attempt-outcome-projection'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import { LocalPtyProvider } from '../../../../../../providers/local-pty/local-pty-provider'
import type { IPtyProvider } from '../../../../../../providers/pty/provider-contract'
import { listLocalProcessesForExitProofFromRuntimeController } from '../../../../../../ipc/pty/runtime/inventory-operations'
import { observeInProcessWorkerExits } from '../../../../../../ipc/pty/runtime/in-process-exit-observer'
import { readSystemBootId } from '../../../../../../system/system-boot'
import { formatWorkerTerminalProcessBootStamp } from '../../../../../orchestration/terminal-authority/release/worker-terminal-boot-exit-proof'
import { PTY_CONTROLLER_LIST_TIMEOUT_MS } from '../../../../../terminal/lifecycle/pty-controller-inventory-budget'
import { DaemonSessionOwnerResolver } from '../../../../../../daemon/providers/routing/daemon-session-owner-resolution'
import { sweepStoppedWorkerTerminals } from '../../../../../orchestration/terminal-authority/release/stopped-worker-terminal-release'
import { createLegacyDaemonAdapters } from '../../../../../../daemon/providers/routing/daemon-legacy-adapters'
import { mayUnaskedDaemonRunSessions } from '../../../../../../daemon/providers/routing/daemon-unlisted-session'
import {
  createWorkerReleaseFixture,
  deferred,
  workerIncarnation,
  type WorkerReleaseFixture
} from './worker-release.test-fixture'

const workerGeneration = '11111111-1111-4111-8111-111111111111'
const otherGeneration = '33333333-3333-4333-8333-333333333333'

/**
 * Two daemon generations behind the real routing resolver, each listing `pty-worker` under its own
 * incarnation, with the route on the first (or, with `routed: false`, on neither). The routed view lists only the first.
 */
function twoGenerationDaemon(
  routedIncarnation: string,
  unroutedIncarnation: string,
  routed = true
): Pick<IPtyProvider, 'listProcesses'> {
  const generation = (incarnationId: string) => ({
    listProcesses: async () => [{ id: 'pty-worker', incarnationId, cwd: '', title: '' }]
  })
  const routedGeneration = generation(routedIncarnation)
  const generations = [routedGeneration, generation(unroutedIncarnation)]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: inventory listing reads only listProcesses from each generation.
  const providers = generations as unknown as IPtyProvider[]
  const resolver = new DaemonSessionOwnerResolver(providers, new Map())
  if (routed) {
    resolver.recordRoute('pty-worker', providers[0]!, routedIncarnation)
  }
  return { listProcesses: (opts) => resolver.listProcesses(opts) }
}

describe('worker release once the exact process is proven exited', () => {
  let db: OrchestrationDb
  let dbOpen = false
  let runtime: OrcaRuntimeService
  let fixture: WorkerReleaseFixture

  function setup(): void {
    fixture = createWorkerReleaseFixture()
    ;({ db, runtime } = fixture)
    dbOpen = true
  }

  afterEach(() => {
    newerDaemonHold.held = false
    observeInProcessWorkerExits(undefined)
    if (dbOpen) {
      dbOpen = false
      db.close()
    }
    vi.restoreAllMocks()
  })

  const call = (name: string, params: Record<string, unknown>) => fixture.call(name, params)
  const startSettledWorker = (outcome?: 'succeeded' | 'failed') =>
    fixture.startSettledWorker(outcome)
  const loseWorkerTerminal: WorkerReleaseFixture['loseWorkerTerminal'] = (listing) =>
    fixture.loseWorkerTerminal(listing)
  const goneAfterSettle = () => fixture.goneAfterSettle()
  const workerBoot = (dispatchId: string) => fixture.workerBoot(dispatchId)
  const saveSession = (resourceId: string, sessionId: string) =>
    fixture.saveSession(resourceId, sessionId)

  it('keeps a worker the coordinator kept open while its exit proof was pending', async () => {
    setup()
    const listing = deferred<{ processes: never[]; inProcessOwner: boolean }>()
    loseWorkerTerminal(() => listing.promise)
    const { dispatchId } = await startSettledWorker()
    goneAfterSettle()

    const release = call('orchestration.workerRelease', { dispatch: dispatchId })
    await vi.waitFor(() =>
      expect(db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)?.release_state).toBe(
        'requested'
      )
    )
    await call('orchestration.workerRetain', { dispatch: dispatchId })
    listing.resolve({ processes: [], inProcessOwner: false })

    await expect(release).resolves.toMatchObject({ state: 'retained', processAction: 'none' })
    expect(db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)).toMatchObject({
      ownership_state: 'owned',
      release_state: 'retained'
    })
    expect(db.terminalArchives.getWorkerTerminalArchive(dispatchId)).toBeUndefined()
  })

  it('cannot prove a recorded worker exited until local terminals finish starting', async () => {
    setup()
    let finishStartup!: () => void
    const startup = new Promise<void>((resolve) => (finishStartup = resolve))
    let serving: Pick<IPtyProvider, 'listProcesses'> = new LocalPtyProvider()
    loseWorkerTerminal(() =>
      listLocalProcessesForExitProofFromRuntimeController(
        { getLocalPtyProviderStartupPromise: () => startup },
        () => serving
      )
    )
    const scope = JSON.stringify({ kind: 'local', hostId: 'local' })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const pending = runtime.parts.ptyHost.inspectTerminalProcessIncarnationLiveness(
        workerIncarnation,
        scope
      )
      await vi.advanceTimersByTimeAsync(PTY_CONTROLLER_LIST_TIMEOUT_MS)
      await expect(pending).resolves.toBe('unverifiable')
    } finally {
      vi.useRealTimers()
    }

    serving = {
      listProcesses: async () => [
        {
          id: 'pty-worker',
          incarnationId: '11111111-1111-4111-8111-111111111111',
          cwd: '',
          title: ''
        }
      ]
    }
    finishStartup()
    await expect(
      runtime.parts.ptyHost.inspectTerminalProcessIncarnationLiveness(workerIncarnation, scope)
    ).resolves.toBe('live')
    serving = { listProcesses: async () => [] }
    await expect(
      runtime.parts.ptyHost.inspectTerminalProcessIncarnationLiveness(workerIncarnation, scope)
    ).resolves.toBe('exited')
  })

  it('proves a local worker started in another boot exited, though no listing can vouch', async () => {
    // Writers and the exit proof read the id primed at startup.
    const thisBoot = await readSystemBootId()
    expect(thisBoot).not.toBeNull()
    setup()
    loseWorkerTerminal(async () => {
      throw new Error('A daemon outside the inventory may still run local terminals.')
    })
    const { dispatchId } = await startSettledWorker()
    const boot = workerBoot(dispatchId)
    const inspect = (scope: object) =>
      runtime.parts.ptyHost.inspectTerminalProcessIncarnationLiveness(
        workerIncarnation,
        JSON.stringify(scope)
      )
    const local = { kind: 'local', hostId: 'local' }

    // Started in this boot, or with no valid boot stamp: absence still proves nothing.
    expect(boot.read()).toBe(formatWorkerTerminalProcessBootStamp(thisBoot!, workerIncarnation))
    await expect(inspect(local)).resolves.toBe('unverifiable')
    for (const invalidStamp of [
      null,
      '',
      'another-boot',
      // Simulates a v55 downgrade rewriting process_incarnation without updating process_boot_id.
      formatWorkerTerminalProcessBootStamp(
        'another-boot',
        'pty-other:22222222-2222-4222-8222-222222222222'
      )
    ]) {
      boot.set(invalidStamp)
      await expect(inspect(local)).resolves.toBe('unverifiable')
    }

    boot.set(formatWorkerTerminalProcessBootStamp('another-boot', workerIncarnation))
    await expect(inspect(local)).resolves.toBe('exited')
    // A remote host may not have rebooted with this one.
    await expect(inspect({ kind: 'ssh', targetId: 'host-1' })).resolves.toBe('unverifiable')
    // A live exact listing still wins over a stale boot stamp, without querying SQLite for boot evidence.
    const [ptyId, incarnationId] = workerIncarnation.split(':')
    loseWorkerTerminal(async () => ({
      processes: [{ id: ptyId, incarnationId, cwd: '', title: '' }],
      inProcessOwner: true
    }))
    const prepareSpy = vi.spyOn(db.db, 'prepare')
    await expect(inspect(local)).resolves.toBe('live')
    expect(
      prepareSpy.mock.calls.filter(([sql]) => String(sql).includes('process_boot_id'))
    ).toHaveLength(0)
    prepareSpy.mockRestore()
  })

  describe("when daemon generations share the worker's PTY id", () => {
    function serveLocalDaemon(
      daemon: Pick<IPtyProvider, 'listProcesses'>,
      mayUnlistedDaemonOwnPtys?: () => Promise<boolean>
    ): void {
      loseWorkerTerminal(() =>
        listLocalProcessesForExitProofFromRuntimeController(
          { getLocalPtyProviderStartupPromise: () => undefined },
          () => daemon,
          PTY_CONTROLLER_LIST_TIMEOUT_MS,
          mayUnlistedDaemonOwnPtys
        )
      )
    }

    /** Older daemons as discovery leaves them in `runtimeDir`; the proof then asks about the rest. */
    async function discoverLegacyDaemons(runtimeDir: string): Promise<() => Promise<boolean>> {
      const adapters = await createLegacyDaemonAdapters(
        runtimeDir,
        path.join(runtimeDir, 'history')
      )
      const asked = new Set(adapters.map((adapter) => adapter.protocolVersion))
      return () => mayUnaskedDaemonRunSessions(runtimeDir, asked)
    }

    async function stoppedWorkerFromBeforeTheSweep(
      prepare?: (resourceId: string, dispatchId: string) => void
    ): Promise<string> {
      const { dispatchId } = await startSettledWorker()
      prepare?.(db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)!.id, dispatchId)
      db.db
        .prepare("UPDATE worker_dispatches SET state = 'stopped' WHERE dispatch_id = ?")
        .run(dispatchId)
      // The sweep judges only rows written before its own (whole-second) start.
      db.db
        .prepare(
          "UPDATE worker_terminal_resources SET updated_at = datetime('now', '-1 minute') WHERE owner_dispatch_id = ?"
        )
        .run(dispatchId)
      goneAfterSettle()
      return dispatchId
    }

    it('keeps a release pending while the worker lives on in an unrouted generation', async () => {
      setup()
      serveLocalDaemon(twoGenerationDaemon(otherGeneration, workerGeneration))
      const { dispatchId } = await startSettledWorker()
      goneAfterSettle()

      await expect(
        call('orchestration.workerRelease', { dispatch: dispatchId })
      ).resolves.toMatchObject({ state: 'release_unknown', processAction: 'none' })
      expect(
        db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)?.release_state
      ).not.toBe('released')
      expect(db.terminalArchives.getWorkerTerminalArchive(dispatchId)).toBeUndefined()
    })

    it('releases once neither generation lists the worker', async () => {
      setup()
      serveLocalDaemon(twoGenerationDaemon(otherGeneration, '44444444-4444-4444-8444-444444444444'))
      const { dispatchId } = await startSettledWorker()
      goneAfterSettle()

      await expect(
        call('orchestration.workerRelease', { dispatch: dispatchId })
      ).resolves.toMatchObject({ state: 'released', processAction: 'none' })
    })

    it.each(['.5', 'e3', ''])(
      'keeps a release pending when discovery keeps a torn older-daemon record (pid then %j) it cannot rule out',
      async (tail) => {
        setup()
        const runtimeDir = mkdtempSync(path.join(os.tmpdir(), 'orca-legacy-discovery-'))
        try {
          // A torn record whose integer prefix names an exited process, and no socket: that ESRCH would
          // speak for another process, so discovery keeps the record and the proof stays declined.
          const exitedPid = spawnSync(process.execPath, ['-e', '']).pid
          writeFileSync(path.join(runtimeDir, 'daemon-v5.pid'), `{"pid": ${exitedPid}${tail}`)
          const guard = await discoverLegacyDaemons(runtimeDir)
          expect(existsSync(path.join(runtimeDir, 'daemon-v5.pid'))).toBe(true)
          serveLocalDaemon(twoGenerationDaemon(otherGeneration, otherGeneration), guard)
          const { dispatchId } = await startSettledWorker()
          goneAfterSettle()

          await expect(
            runtime.parts.ptyHost.inspectTerminalProcessIncarnationLiveness(
              workerIncarnation,
              JSON.stringify({ kind: 'local', hostId: 'local' })
            )
          ).resolves.toBe('unverifiable')
          await expect(
            call('orchestration.workerRelease', { dispatch: dispatchId })
          ).resolves.toMatchObject({ state: 'release_unknown', processAction: 'none' })
          expect(
            db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)?.ownership_state
          ).toBe('owned')
        } finally {
          rmSync(runtimeDir, { recursive: true, force: true })
        }
      }
    )

    it('keeps the archive a stopped worker already had, byte for byte, when the sweep releases it', async () => {
      setup()
      serveLocalDaemon(twoGenerationDaemon(otherGeneration, otherGeneration, false))
      const content = '{"version":3,"agent":"claude","sessionId":"kept-session"}'
      const dispatchId = await stoppedWorkerFromBeforeTheSweep((resourceId, owner) => {
        saveSession(resourceId, 'newer-session')
        db.terminalArchives.storeWorkerTerminalArchiveBeforeStop({
          dispatchId: owner,
          resourceId,
          kind: 'transcript_pin',
          content,
          archiveSource: 'transcript',
          archiveStatus: 'captured'
        })
      })

      await sweepStoppedWorkerTerminals(runtime, () => false)

      expect(db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)?.release_state).toBe(
        'released'
      )
      expect(db.terminalArchives.getWorkerTerminalArchive(dispatchId)?.content).toBe(content)
    })

    it('refuses when the daemon inventory is incomplete', async () => {
      setup()
      const resolver = new DaemonSessionOwnerResolver(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: inventory listing reads only listProcesses.
        [
          {
            listProcesses: async () => {
              throw new Error('generation unreachable')
            }
          }
        ] as unknown as IPtyProvider[],
        new Map()
      )
      serveLocalDaemon({ listProcesses: (opts) => resolver.listProcesses(opts) })
      await expect(
        runtime.parts.ptyHost.inspectTerminalProcessIncarnationLiveness(
          workerIncarnation,
          JSON.stringify({ kind: 'local', hostId: 'local' })
        )
      ).resolves.toBe('unverifiable')
    })
  })

  it('lets one of two racing releases of a stopped worker settle it; the other reports already released', async () => {
    setup()
    const listing = deferred<{ processes: never[]; inProcessOwner: boolean }>()
    const proving = vi.fn(() => listing.promise)
    loseWorkerTerminal(proving)
    const { dispatchId } = await startSettledWorker()
    db.db
      .prepare("UPDATE worker_dispatches SET state = 'stopped' WHERE dispatch_id = ?")
      .run(dispatchId)
    goneAfterSettle()

    const first = call('orchestration.workerRelease', { dispatch: dispatchId })
    const second = call('orchestration.workerRelease', { dispatch: dispatchId })
    await vi.waitFor(() => expect(proving).toHaveBeenCalledTimes(2))
    listing.resolve({ processes: [], inProcessOwner: false })

    const states = (await Promise.all([first, second])).map((receipt) =>
      typeof receipt === 'object' && receipt !== null && 'state' in receipt ? receipt.state : null
    )
    expect(states.toSorted()).toEqual(['already_released', 'released'])
    // The winner alone announces the transition.
    expect(
      vi
        .mocked(runtime.parts.mail.notifyMessageArrived)
        .mock.calls.filter(
          ([target, kind]) => target === `dispatch:${dispatchId}` && kind === 'status'
        )
    ).toHaveLength(1)
  })
})
