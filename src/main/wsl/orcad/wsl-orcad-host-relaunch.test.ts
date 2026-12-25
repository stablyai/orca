import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrcadTerminalCensus } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import type { OrcadSlotOptions } from '../../managed-server/activation/orcad-recovery-slot'
import type { OrcadRemoteContext } from '../../managed-server/install/orcad-remote-context'
import type { ServeReadiness } from '../../server/serve-readiness'
import type { WslOrcadLaunchFacts } from './wsl-orcad-active-probe'
import type { WslOrcadHostTarget } from './wsl-orcad-host-target'
import type { WslOrcadIncumbent } from './wsl-orcad-incumbent'
import { OrcadLaunchBlockedError } from '../../managed-server/activation/orcad-launch-blocked'
import { retryableConnectFailure } from '../host-lifecycle/wsl-host-connect-failure'

const { stopIncumbent, wakeStoppedManagedOrcad } = vi.hoisted(() => ({
  stopIncumbent: vi.fn(),
  wakeStoppedManagedOrcad: vi.fn()
}))
// The real fenced stop runs; only the lock, record and remote stop are faked.
vi.mock('../../managed-server/activation/orcad-activation-lock', () => ({
  withOrcadActivationLock: async (_slot: unknown, run: (lock: unknown) => unknown) =>
    await run({ retain: () => {} })
}))
vi.mock('../../managed-server/activation/orcad-activation-record-store', () => ({
  readOrcadActivationRecord: async () => ({ active: '1.4.269' })
}))
vi.mock(import('../../managed-server/lifecycle/orcad-managed-remote-stop'), async (original) => ({
  ...(await original()),
  readRemoteOrcadManagedStopTarget: async () => ({
    state: 'ready',
    fencedManagedStop: true,
    context: {
      version: '1.4.269',
      runtimeId: 'test-runtime',
      instance: {
        pid: 1,
        startedAtMs: 2000,
        nonce: 'test-start',
        lockPath: '/home/qa/.orca/orcad.lock'
      }
    }
  })
}))
vi.mock('../../managed-server/lifecycle/orcad-rollback-terminal-barrier', () => ({
  stopIncumbentBehindTerminalBarrier: stopIncumbent
}))
vi.mock('../../managed-server/lifecycle/orcad-managed-wake', () => ({ wakeStoppedManagedOrcad }))

const { relaunchUnlessMoveReady } = await import('./wsl-orcad-host-relaunch')

const IDLE: OrcadTerminalCensus = {
  liveSessions: 0,
  startedSinceActivation: 0,
  daemonProtocolVersion: null,
  inProcessSessions: 0,
  chatSessions: 0,
  answered: true
}

let environment = 0

const DISTRO_ID = '11111111-2222-3333-4444-555555555555'

type RelaunchReads = { connectDistroId?: string | null; restartedDistroId?: string | null }

function relaunch(
  census: OrcadTerminalCensus,
  recounted: OrcadTerminalCensus = census,
  launch: WslOrcadLaunchFacts = { mode: 'other', distroGuid: null },
  distroId: string | null = DISTRO_ID,
  { connectDistroId = null, restartedDistroId = DISTRO_ID }: RelaunchReads = {}
) {
  const incumbent: WslOrcadIncumbent = {
    census,
    readiness: null,
    recount: async () => ({ ...recounted, admissionClosedUntil: 60_000 }),
    releaseAdmission: async () => {}
  }
  // Restarts are remembered per environment for the session; keep cases independent.
  environment += 1
  return relaunchUnlessMoveReady({
    environmentId: `wsl-${environment}`,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stubbed incumbent read and stop never touch the context.
    context: {} as OrcadRemoteContext<WslOrcadHostTarget>,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked lock, record, stop and wake never read the slot.
    slot: {} as OrcadSlotOptions,
    fullVersion: '1.4.269',
    paired: null,
    moveRunning: () => false,
    readIncumbent: async () => incumbent,
    launch,
    connectDistroId,
    rereadDistroId: async () => distroId,
    reprobe: async () => ({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the relaunch only passes readiness through.
      readiness: {} as ServeReadiness,
      launch: { mode: 'wsl-host' as const, distroGuid: restartedDistroId }
    })
  })
}

describe('relaunchUnlessMoveReady', () => {
  beforeEach(() => {
    stopIncumbent.mockReset()
    wakeStoppedManagedOrcad.mockReset()
    stopIncumbent.mockResolvedValue({ state: 'retired' })
    wakeStoppedManagedOrcad.mockResolvedValue({ outcome: 'started' })
  })

  it('restarts a server with no terminals and no chats', async () => {
    const result = await relaunch(IDLE)
    expect(result).toMatchObject({ ready: true, deferredUpdate: null })
    expect(stopIncumbent).toHaveBeenCalledTimes(1)
    expect(wakeStoppedManagedOrcad).toHaveBeenCalledTimes(1)
  })

  it('keeps a server running a native chat with no terminals', async () => {
    const result = await relaunch({ ...IDLE, chatSessions: 1 })
    expect(result).toMatchObject({
      ready: true,
      deferredUpdate: { reason: expect.stringContaining('1 chat runs on it') }
    })
    expect(stopIncumbent).not.toHaveBeenCalled()
  })

  it('treats a server that cannot report its chats as running one', async () => {
    const { chatSessions: _, ...older } = IDLE
    for (const census of [older, { ...IDLE, chatSessions: null }]) {
      const result = await relaunch(census)
      expect(result).toMatchObject({
        ready: true,
        deferredUpdate: { reason: expect.stringContaining('could not tell whether a chat runs') }
      })
    }
    expect(stopIncumbent).not.toHaveBeenCalled()
  })

  it('keeps the server when a chat starts before the fenced recount', async () => {
    const result = await relaunch(IDLE, { ...IDLE, chatSessions: 2 })
    expect(result).toMatchObject({
      ready: true,
      deferredUpdate: { reason: expect.stringContaining('2 chats run on it') }
    })
    expect(stopIncumbent).not.toHaveBeenCalled()
    expect(wakeStoppedManagedOrcad).not.toHaveBeenCalled()
  })

  describe('when a WSL host started the server without the distro’s id', () => {
    const noId: WslOrcadLaunchFacts = { mode: 'wsl-host', distroGuid: null }

    it('restarts it when nothing runs on it', async () => {
      expect(await relaunch(IDLE, IDLE, noId)).toMatchObject({ ready: true, deferredUpdate: null })
      expect(stopIncumbent).toHaveBeenCalledTimes(1)
    })

    it('keeps it serving, with the restart offered, while a terminal runs', async () => {
      const busy = { ...IDLE, liveSessions: 1 }
      expect(await relaunch(busy, busy, noId)).toMatchObject({
        ready: true,
        deferredUpdate: { code: 'orcad_distro_id_unproven', forceable: false }
      })
      expect(stopIncumbent).not.toHaveBeenCalled()
    })

    it('restarts one that has the id of an earlier registration', async () => {
      const oldId = { ...noId, distroGuid: '99999999-2222-3333-4444-555555555555' }
      const result = await relaunch(IDLE, IDLE, oldId, DISTRO_ID, { connectDistroId: DISTRO_ID })
      expect(result).toMatchObject({ ready: true, deferredUpdate: null })
      expect(stopIncumbent).toHaveBeenCalledTimes(1)
    })

    it('leaves one with the current id alone when only this connect read an old one', async () => {
      const current = { ...noId, distroGuid: DISTRO_ID }
      const stale = { connectDistroId: '99999999-2222-3333-4444-555555555555' }
      expect(await relaunch(IDLE, IDLE, current, DISTRO_ID, stale)).toBeNull()
      expect(stopIncumbent).not.toHaveBeenCalled()
    })

    it('offers the restart again when the restarted server still has no id', async () => {
      const result = await relaunch(IDLE, IDLE, noId, DISTRO_ID, { restartedDistroId: null })
      expect(result).toMatchObject({
        ready: true,
        deferredUpdate: { code: 'orcad_distro_id_unproven' }
      })
    })

    it('leaves it alone while Windows does not say the id', async () => {
      expect(await relaunch(IDLE, IDLE, noId, null)).toBeNull()
      expect(stopIncumbent).not.toHaveBeenCalled()
    })
  })

  // The restart's wake met an interrupted activation whose relaunch the slot guard refused for
  // good: the typed refusal reaches the reconnect ladder, which stops on it.
  it('rethrows a lasting slot-guard refusal from the restart typed', async () => {
    const lasting = new OrcadLaunchBlockedError('S2', false, { context: 'recovery' })
    wakeStoppedManagedOrcad.mockResolvedValue({
      outcome: 'recovery-refused',
      reason: lasting.message,
      launchBlocked: lasting
    })
    const error = await relaunch(IDLE).catch((caught: unknown) => caught)
    expect(error).toBe(lasting)
    expect(retryableConnectFailure('Ubuntu', error)).toBe(lasting)
  })
})
