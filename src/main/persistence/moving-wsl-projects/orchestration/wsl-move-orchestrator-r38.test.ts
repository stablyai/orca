import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createWslMoveOrchestratorStore,
  wslMoveOrchestratorStorePath
} from './wsl-move-orchestrator-store'
import { WslMoveOrchestrator } from '../wsl-move-orchestrator'
import { fakePorts, stateOf, type Fake } from './wsl-move-orchestrator.test-support'
import type { WslMovedDistroVerdict } from './wsl-move-orchestrator-external-transitions'

const WAKES = ['connect', 'project-opened', 'startup'] as const

describe('a gone, replaced or restored distro after the bridge Restore is retired', () => {
  const running: WslMoveOrchestrator[] = []
  const dirs: string[] = []
  afterEach(async () => {
    for (const orchestrator of running.splice(0)) {
      await orchestrator.whenIdle()
      orchestrator.dispose()
    }
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function start(ports: Fake): WslMoveOrchestrator {
    const orchestrator = new WslMoveOrchestrator(ports)
    running.push(orchestrator)
    return orchestrator
  }

  /** Stage 2 on, a finished move into Ubuntu, and a registry verdict the test sets. */
  function movedInto(verdict: { current: WslMovedDistroVerdict }): Fake {
    return fakePorts({
      finishedMove: (distro) =>
        distro === 'Ubuntu' ? { migrationId: 'm0', distroGuid: 'g' } : null,
      checkMovedDistro: vi.fn(async () => verdict.current)
    })
  }

  async function wakeAll(orchestrator: WslMoveOrchestrator, distro: string): Promise<void> {
    for (const wake of WAKES) {
      await orchestrator.trigger(distro, wake)
    }
  }

  it('offers the new host once a gone distro is registered again, and moves only on the user Move', async () => {
    const verdict: { current: WslMovedDistroVerdict } = { current: 'gone' }
    const ports = movedInto(verdict)
    const orchestrator = start(ports)
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(stateOf(orchestrator, 'Ubuntu')).toEqual({ kind: 'distro-gone' })
    verdict.current = 'replaced'
    await wakeAll(orchestrator, 'Ubuntu')
    expect(stateOf(orchestrator, 'Ubuntu')).toEqual({ kind: 'distro-replaced' })
    expect(ports.start).not.toHaveBeenCalled()

    await orchestrator.userAction('Ubuntu', 'retry')
    await orchestrator.whenIdle()
    expect(ports.start).toHaveBeenCalledTimes(1)
    expect(stateOf(orchestrator, 'Ubuntu')?.kind).toBe('done')
  })

  it.each(['removed', 'not-asked'] as const)(
    'keeps a %s decline through the distro going, a wake while gone, and coming back',
    async (cause) => {
      const verdict: { current: WslMovedDistroVerdict } = { current: 'gone' }
      const ports = movedInto(verdict)
      const orchestrator = start(ports)
      await orchestrator.trigger('Ubuntu', 'connect')
      await orchestrator.releasedByUser('Ubuntu', cause)
      const declined = stateOf(orchestrator, 'Ubuntu')
      expect(declined).toMatchObject({ kind: 'parked', reason: 'declined', cause })
      await wakeAll(orchestrator, 'Ubuntu')
      expect(stateOf(orchestrator, 'Ubuntu')).toEqual(declined)
      verdict.current = 'present'
      await wakeAll(orchestrator, 'Ubuntu')
      expect(stateOf(orchestrator, 'Ubuntu')).toEqual(declined)
      expect(ports.preview).not.toHaveBeenCalled()
      expect(ports.start).not.toHaveBeenCalled()
    }
  )

  it('offers the host when a done distro comes back under a new GUID, on connect and at startup', async () => {
    const verdict: { current: WslMovedDistroVerdict } = { current: 'present' }
    const ports = movedInto(verdict)
    const orchestrator = start(ports)
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(stateOf(orchestrator, 'Ubuntu')?.kind).toBe('done')
    verdict.current = 'replaced'
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(stateOf(orchestrator, 'Ubuntu')).toEqual({ kind: 'distro-replaced' })

    // Startup, with no record yet and no host ready: the registry alone, never a connect.
    const fresh = movedInto(verdict)
    Object.assign(fresh, { movedDistros: () => ['Ubuntu'] })
    const restarted = start(fresh)
    await restarted.recheckMovedDistros()
    expect(stateOf(restarted, 'Ubuntu')).toEqual({ kind: 'distro-replaced' })
    expect(fresh.prepareHost).not.toHaveBeenCalled()
    expect(fresh.preview).not.toHaveBeenCalled()
  })

  // Don't ask again is a decline, which stays as it is; Not now lives on as the answer.
  it.each([
    ['decline', { kind: 'parked', reason: 'declined', cause: 'not-asked' }],
    ['not-now', { kind: 'distro-replaced' }]
  ] as const)(
    'keeps the answer %s through gone, replaced and the old GUID back',
    async (action, shown) => {
      const verdict: { current: WslMovedDistroVerdict } = { current: 'gone' }
      const ports = movedInto(verdict)
      const orchestrator = start(ports)
      await orchestrator.userAction('Ubuntu', action)
      const answer = orchestrator.list()[0]?.answer
      await orchestrator.trigger('Ubuntu', 'connect')
      verdict.current = 'replaced'
      await wakeAll(orchestrator, 'Ubuntu')
      expect(orchestrator.list()[0]).toMatchObject({ state: shown, answer })
      // A replacement waits for the user even when the old GUID shows up again.
      verdict.current = 'present'
      await wakeAll(orchestrator, 'Ubuntu')
      expect(orchestrator.list()[0]).toMatchObject({ state: shown, answer })
      expect(ports.preview).not.toHaveBeenCalled()
      expect(ports.start).not.toHaveBeenCalled()
    }
  )

  it.each([
    ['present', { kind: 'distro-replaced' }],
    ['unknown', { kind: 'distro-replaced' }],
    ['gone', { kind: 'distro-gone' }]
  ] as const)(
    "migrates an older build's Restore offer and release here without an automatic move (%s)",
    async (current, ubuntu) => {
      const userDataPath = mkdtempSync(join(tmpdir(), 'wsl-move-r38-legacy-'))
      dirs.push(userDataPath)
      const legacy = (distro: string, state: unknown) => ({
        distro,
        state,
        attempts: 0,
        appVersion: '1.0.0',
        updatedAt: 0
      })
      // As an older build wrote them: no `answer` key, and the retired states.
      writeFileSync(
        wslMoveOrchestratorStorePath(userDataPath),
        JSON.stringify({
          version: 1,
          distros: {
            // Ubuntu still has its finished move; Debian's Restore released it before the quit.
            ubuntu: legacy('Ubuntu', { kind: 'restore-offered' }),
            debian: legacy('Debian', { kind: 'restore-offered' }),
            alpine: legacy('Alpine', { kind: 'parked', reason: 'declined', cause: 'released-here' })
          }
        })
      )
      const store = createWslMoveOrchestratorStore(userDataPath)
      const ports = movedInto({ current })
      Object.assign(ports, { load: store.load, save: store.save })
      const orchestrator = start(ports)
      const declined = { kind: 'parked', reason: 'declined', cause: 'released-here' }
      expect(stateOf(orchestrator, 'Ubuntu')).toEqual({ kind: 'distro-replaced' })
      expect(stateOf(orchestrator, 'Debian')).toEqual(declined)
      expect(stateOf(orchestrator, 'Alpine')).toEqual(declined)
      for (const distro of ['Ubuntu', 'Debian', 'Alpine']) {
        await wakeAll(orchestrator, distro)
      }
      expect(stateOf(orchestrator, 'Ubuntu')).toEqual(ubuntu)
      expect(stateOf(orchestrator, 'Debian')).toEqual(declined)
      expect(stateOf(orchestrator, 'Alpine')).toEqual(declined)
      expect(ports.preview).not.toHaveBeenCalled()
      expect(ports.start).not.toHaveBeenCalled()
    }
  )
})
