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

describe('R38 after the bridge Restore is retired', () => {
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

  it('declines, never restores, when the user removes the host of a gone distro', async () => {
    const verdict: { current: WslMovedDistroVerdict } = { current: 'gone' }
    const ports = movedInto(verdict)
    const orchestrator = start(ports)
    await orchestrator.trigger('Ubuntu', 'connect')
    await orchestrator.releasedByUser('Ubuntu', 'removed')
    verdict.current = 'replaced'
    await wakeAll(orchestrator, 'Ubuntu')
    expect(stateOf(orchestrator, 'Ubuntu')).toEqual({
      kind: 'parked',
      reason: 'declined',
      cause: 'removed'
    })
    expect(ports.preview).not.toHaveBeenCalled()
  })

  it('leaves a distro that never went alone when only its GUID changed (a re-import)', async () => {
    const verdict: { current: WslMovedDistroVerdict } = { current: 'replaced' }
    const ports = movedInto(verdict)
    const orchestrator = start(ports)
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(stateOf(orchestrator, 'Ubuntu')?.kind).toBe('done')
  })

  it.each([
    ['decline', { kind: 'parked', reason: 'declined', cause: 'not-asked' }],
    ['not-now', { kind: 'parked', reason: 'not-now' }]
  ] as const)(
    'keeps the answer %s through gone, registered again and back',
    async (action, kept) => {
      const verdict: { current: WslMovedDistroVerdict } = { current: 'gone' }
      const ports = movedInto(verdict)
      const orchestrator = start(ports)
      await orchestrator.userAction('Ubuntu', action)
      const answer = orchestrator.list()[0]?.answer
      await orchestrator.trigger('Ubuntu', 'connect')
      verdict.current = 'replaced'
      await wakeAll(orchestrator, 'Ubuntu')
      expect(orchestrator.list()[0]).toMatchObject({ state: { kind: 'distro-replaced' }, answer })
      verdict.current = 'present'
      await wakeAll(orchestrator, 'Ubuntu')
      expect(stateOf(orchestrator, 'Ubuntu')).toMatchObject(kept)
      expect(ports.preview).not.toHaveBeenCalled()
      expect(ports.start).not.toHaveBeenCalled()
    }
  )

  it("migrates an older build's Restore offer and release here without an automatic move", async () => {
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
    const ports = movedInto({ current: 'unknown' })
    Object.assign(ports, { load: store.load, save: store.save })
    const orchestrator = start(ports)
    const declined = { kind: 'parked', reason: 'declined', cause: 'released-here' }
    expect(stateOf(orchestrator, 'Ubuntu')).toEqual({ kind: 'distro-replaced' })
    expect(stateOf(orchestrator, 'Debian')).toEqual(declined)
    expect(stateOf(orchestrator, 'Alpine')).toEqual(declined)
    for (const distro of ['Ubuntu', 'Debian', 'Alpine']) {
      await wakeAll(orchestrator, distro)
    }
    expect(ports.preview).not.toHaveBeenCalled()
    expect(ports.start).not.toHaveBeenCalled()
  })
})
