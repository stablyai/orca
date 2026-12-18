// Orca's own move tells the user what moved until they dismiss it, whatever the distro does next.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WslMoveOrchestrator } from '../wsl-move-orchestrator'
import { fakePorts, type Fake } from './wsl-move-orchestrator.test-support'

describe("the notice of Orca's own move", () => {
  let ports: Fake
  let orchestrator: WslMoveOrchestrator
  const notice = () => orchestrator.list()[0]?.notice

  beforeEach(() => {
    ports = fakePorts()
    orchestrator = new WslMoveOrchestrator(ports)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(async () => {
    await orchestrator.whenIdle()
    orchestrator.dispose()
    vi.restoreAllMocks()
  })

  it('stays through later moves, failures and waits until the user has seen it', async () => {
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(notice()).toEqual({ kind: 'moved', migrationId: 'm1' })
    // A later move of new projects fails, then waits on busy terminals.
    vi.mocked(ports.start).mockResolvedValueOnce({
      outcome: 'refused',
      code: 'wsl_move_pause_failed',
      paused: true
    })
    await orchestrator.trigger('Ubuntu', 'startup')
    expect(orchestrator.list()[0]?.state.kind).toBe('backoff')
    vi.mocked(ports.preview).mockResolvedValueOnce({
      outcome: 'refused',
      code: 'wsl_move_terminals_blocked'
    })
    ports.clock.now += 24 * 60 * 60_000
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(orchestrator.list()[0]?.state.kind).toBe('deferred')
    expect(notice()).toEqual({ kind: 'moved', migrationId: 'm1' })
    await orchestrator.userAction('Ubuntu', 'notice-seen')
    expect(notice()).toBeUndefined()
    const events = vi.mocked(ports.track).mock.calls.map(([, , , event]) => event?.kind)
    expect(events.filter((kind) => kind === 'notice-shown')).toHaveLength(1)
    expect(events.filter((kind) => kind === 'notice-seen')).toHaveLength(1)
  })

  it('waits for a move that may have reached the host until its journal shows it committed', async () => {
    vi.mocked(ports.start).mockResolvedValueOnce({
      outcome: 'waiting-for-host',
      migrationId: 'm2',
      detail: 'host_unreachable'
    })
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(notice()).toEqual({ kind: 'moved', migrationId: 'm2', pending: true })
    ports.finishedMove = () => ({ migrationId: 'm2' })
    vi.mocked(ports.preview).mockResolvedValueOnce({
      outcome: 'refused',
      code: 'wsl_move_nothing_new'
    })
    await orchestrator.trigger('Ubuntu', 'startup')
    expect(notice()).toEqual({ kind: 'moved', migrationId: 'm2' })
  })

  it("is never set for the user's own move", async () => {
    await orchestrator.userAction('Ubuntu', 'retry')
    await orchestrator.whenIdle()
    expect(orchestrator.list()[0]?.state.kind).toBe('done')
    expect(notice()).toBeUndefined()
  })
})
