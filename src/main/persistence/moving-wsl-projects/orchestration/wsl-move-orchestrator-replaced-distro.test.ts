import { describe, expect, it } from 'vitest'
import { setWslHostDistroId } from '../../../../shared/remote-runtime/host-store/runtime-environment-wsl-host-operations'
import type {
  WslMoveOrchestratorState,
  WslMoveOrchestratorTrigger
} from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import { seedWslMoveCutover } from '../../__fixtures__/wsl-mover/wsl-move-journal-seeding'
import { stateOf } from './wsl-move-orchestrator.test-support'
import {
  movedUnderOldGuid,
  NEW_GUID,
  nothingHeld,
  OLD_GUID,
  useNewHostRig
} from './wsl-move-orchestrator-new-host.test-support'

const STATES: WslMoveOrchestratorState[] = [
  { kind: 'idle' },
  { kind: 'pending' },
  { kind: 'done', migrationId: 'm0' },
  { kind: 'backoff', nextAttemptAt: 0, reason: 'wsl_move_pause_failed' },
  { kind: 'deferred', blockers: [], rechecks: 0 },
  { kind: 'waiting-for-host', migrationId: 'm0' },
  { kind: 'parked', reason: 'host-update-required' }
]
const TRIGGERS: WslMoveOrchestratorTrigger[] = [
  'timer',
  'connect',
  'project-opened',
  'project-restored',
  'user'
]

describe('a distro replaced while one of its projects is still on this computer', () => {
  const { rig, chain, rowOf, start, hostGuid } = useNewHostRig()
  const oneLeft = (state?: WslMoveOrchestratorState, userAsked?: true) =>
    start({ host: nothingHeld, rows: [rowOf('repo-1'), rowOf('repo-2')], state, userAsked })

  describe.each(STATES)('$kind', (state) => {
    it.each(TRIGGERS)('%s offers it and reaches no host', async (trigger) => {
      seedWslMoveCutover(rig.userDataPath, movedUnderOldGuid('m0', ['repo-1']))
      const { ports, orchestrator } = oneLeft(state)
      // A timer goes on only with a ready host; every other wake would connect one.
      ports.isHostReady = () => trigger === 'timer'
      await orchestrator.trigger('Ubuntu', trigger)
      await orchestrator.whenIdle()
      expect(ports.prepareHost).not.toHaveBeenCalled()
      expect(ports.start).not.toHaveBeenCalled()
      // A timer never starts a parked move, so it has nothing to ask the registry for.
      const isLeftParked = trigger === 'timer' && state.kind === 'parked'
      expect(stateOf(orchestrator, 'Ubuntu')?.kind).toBe(
        isLeftParked ? 'parked' : 'distro-replaced'
      )
    })
  })

  it('connects no host to settle an interrupted move either', async () => {
    const { ports, orchestrator } = oneLeft({ kind: 'pending' })
    ports.unsettledMove = () => 'in-doubt'
    ports.isHostReady = () => false
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(ports.prepareHost).not.toHaveBeenCalled()
    expect(ports.settleMove).not.toHaveBeenCalled()
    expect(stateOf(orchestrator, 'Ubuntu')).toEqual({ kind: 'distro-replaced' })
  })

  it.each(TRIGGERS)('offers it for a postponed move the user asked for: %s', async (trigger) => {
    seedWslMoveCutover(rig.userDataPath, movedUnderOldGuid('m0', ['repo-1']))
    const { ports, orchestrator } = oneLeft({ kind: 'deferred', blockers: [], rechecks: 0 }, true)
    await orchestrator.trigger('Ubuntu', trigger)
    expect(ports.start).not.toHaveBeenCalled()
    expect(stateOf(orchestrator, 'Ubuntu')).toEqual({ kind: 'distro-replaced' })
    expect(orchestrator.list()[0]?.userAsked).toBeUndefined()
  })

  it.each(TRIGGERS)('moves nothing while the registry cannot be read: %s', async (trigger) => {
    seedWslMoveCutover(rig.userDataPath, movedUnderOldGuid('m0', ['repo-1']))
    const { ports, orchestrator } = oneLeft({ kind: 'deferred', blockers: [], rechecks: 0 })
    ports.checkMovedDistro = async () => 'unknown'
    await orchestrator.trigger('Ubuntu', trigger)
    expect(ports.prepareHost).not.toHaveBeenCalled()
    expect(ports.start).not.toHaveBeenCalled()
    expect(stateOf(orchestrator, 'Ubuntu')).toMatchObject({
      kind: 'backoff',
      reason: 'wsl_move_distro_unverified'
    })
  })

  it('keeps Not now when an interrupted move cannot be told from the registry', async () => {
    const notNow = { kind: 'parked', reason: 'not-now', until: 1e15 } as const
    const { ports, orchestrator } = oneLeft(notNow)
    ports.unsettledMove = () => 'in-doubt'
    ports.checkMovedDistro = async () => 'unknown'
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(ports.settleMove).not.toHaveBeenCalled()
    expect(stateOf(orchestrator, 'Ubuntu')).toEqual(notNow)
  })

  it('waits when the registry cannot be read, asking less and less often', async () => {
    seedWslMoveCutover(rig.userDataPath, movedUnderOldGuid('m0', ['repo-1']))
    const { ports, orchestrator } = oneLeft({ kind: 'pending' })
    let asked = 0
    ports.checkMovedDistro = async () => {
      asked++
      return 'unknown'
    }
    await orchestrator.trigger('Ubuntu', 'timer')
    expect(stateOf(orchestrator, 'Ubuntu')).toMatchObject({ kind: 'backoff', retries: 1 })
    for (let minute = 0; minute < 60; minute++) {
      await ports.advance(60_000)
    }
    expect(asked).toBe(3)
    expect(ports.prepareHost).not.toHaveBeenCalled()
    expect(ports.start).not.toHaveBeenCalled()
  })

  it('still offers the older projects once later ones moved under the new id', async () => {
    seedWslMoveCutover(rig.userDataPath, movedUnderOldGuid('m0', ['repo-1']))
    seedWslMoveCutover(
      rig.userDataPath,
      movedUnderOldGuid('m1', ['repo-2'], { supersedesMigrationId: 'm0' }, NEW_GUID)
    )
    setWslHostDistroId(rig.userDataPath, 'wsl:Ubuntu', NEW_GUID)
    const { orchestrator } = start({
      host: { ...nothingHeld, repoIds: ['repo-2'] },
      rows: [rowOf('repo-1'), rowOf('repo-2')]
    })
    await orchestrator.recheckMovedDistros()
    expect(stateOf(orchestrator, 'Ubuntu')).toEqual({ kind: 'distro-replaced' })
    await orchestrator.userAction('Ubuntu', 'move-to-new-host')
    await orchestrator.whenIdle()
    await orchestrator.recheckMovedDistros()
    expect(stateOf(orchestrator, 'Ubuntu')?.kind).toBe('done')
  })

  it('offers a first move too, and one click goes on with it', async () => {
    const { ports, orchestrator } = oneLeft({ kind: 'pending' })
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(stateOf(orchestrator, 'Ubuntu')).toEqual({ kind: 'distro-replaced' })
    expect(hostGuid()).toBe(OLD_GUID)
    await orchestrator.userAction('Ubuntu', 'move-to-new-host')
    await orchestrator.whenIdle()
    expect(hostGuid()).toBe(NEW_GUID)
    expect(ports.start).toHaveBeenCalledTimes(1)
    expect(chain()).toEqual([])
  })

  // 'present': an older build's Restore left the offer behind; it must not start moving by itself.
  it.each(['replaced', 'present'] as const)(
    'the first-move offer survives a restart, and nothing moves without a click: %s',
    async (verdict) => {
      const { ports, orchestrator } = oneLeft({ kind: 'distro-replaced' })
      ports.checkMovedDistro = async () => verdict
      ports.isHostReady = () => true
      await orchestrator.recheckMovedDistros()
      for (const trigger of TRIGGERS.filter((each) => each !== 'user')) {
        await orchestrator.trigger('Ubuntu', trigger)
      }
      expect(ports.start).not.toHaveBeenCalled()
      expect(stateOf(orchestrator, 'Ubuntu')).toEqual({ kind: 'distro-replaced' })
      await orchestrator.userAction('Ubuntu', 'move-to-new-host')
      await orchestrator.whenIdle()
      expect(ports.start).toHaveBeenCalledTimes(1)
    }
  )
})
