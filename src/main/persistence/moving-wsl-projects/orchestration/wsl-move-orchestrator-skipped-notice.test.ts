// Orca's own move tells the user which projects it left on this computer for a path conflict:
// with no dialog, nothing else would say that they still open through the bridge.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  WslMoveRefusedProject,
  WslMoveResult
} from '../../../../shared/wsl-move/wsl-move-driver-types'
import { wslMoveJournalKey } from '../../../../shared/wsl-move/wsl-move-cutover'
import type { WslMoveOrchestratorRecord } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import { WslMoveOrchestrator } from '../wsl-move-orchestrator'
import { fakePorts, type Fake } from './wsl-move-orchestrator.test-support'
import { withWslMoveAutoMoveNoticeConfirmed } from './wsl-move-orchestrator-retake'
import { createWslMoveOrchestratorStore } from './wsl-move-orchestrator-store'

const refused: WslMoveRefusedProject[] = [
  { kind: 'repo' as const, id: 'app', reason: 'host-path-conflict' },
  { kind: 'repo' as const, id: 'site-again', reason: 'move-path-duplicate' },
  // Never movable from this distro: not a project the move left behind.
  { kind: 'repo' as const, id: 'on-c', reason: 'windows-drive' },
  { kind: 'folder-workspace' as const, id: 'notes', reason: 'mixed-locations' }
]

const movedLeaving = (left: typeof refused): WslMoveResult => ({
  outcome: 'moved',
  migrationId: 'm1',
  phase: 'retained',
  reloadRequired: true,
  refused: left
})

describe('the notice of what an automatic move left on this computer', () => {
  let ports: Fake
  let orchestrator: WslMoveOrchestrator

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

  const startReturns = (result: WslMoveResult) => vi.mocked(ports.start).mockResolvedValue(result)

  it('names the repos it left for a path conflict, by id and reason only', async () => {
    startReturns(movedLeaving(refused))
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(orchestrator.list()[0]?.notice).toEqual({
      kind: 'moved',
      migrationId: 'm1',
      skipped: [
        { id: 'app', reason: 'host-path-conflict' },
        { id: 'site-again', reason: 'move-path-duplicate' }
      ]
    })
  })

  it('keeps at most 20 and counts the rest', async () => {
    const many = Array.from({ length: 23 }, (_, i) => ({
      kind: 'repo' as const,
      id: `r${i}`,
      reason: 'host-path-conflict'
    }))
    startReturns(movedLeaving(many))
    await orchestrator.trigger('Ubuntu', 'connect')
    const notice = orchestrator.list()[0]?.notice
    expect(notice?.kind === 'moved' && notice.skipped?.map(({ id }) => id)).toEqual(
      many.slice(0, 20).map(({ id }) => id)
    )
    expect(notice).toMatchObject({ skippedMore: 3 })
  })

  it('keeps the list on a move that waits for the host, through its confirmation', async () => {
    startReturns({
      outcome: 'waiting-for-host',
      migrationId: 'm1',
      detail: 'host unreachable',
      refused
    })
    await orchestrator.trigger('Ubuntu', 'connect')
    const waiting = orchestrator.list()[0]
    expect(waiting?.notice).toMatchObject({
      pending: true,
      skipped: [{ id: 'app' }, { id: 'site-again' }]
    })
    const shown = withWslMoveAutoMoveNoticeConfirmed(waiting!, 'm1').notice
    expect(shown).toEqual({
      kind: 'moved',
      migrationId: 'm1',
      skipped: [
        { id: 'app', reason: 'host-path-conflict' },
        { id: 'site-again', reason: 'move-path-duplicate' }
      ]
    })
  })

  it('adds nothing when the move left nothing for a path conflict', async () => {
    startReturns(movedLeaving(refused.slice(2)))
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(orchestrator.list()[0]?.notice).toEqual({ kind: 'moved', migrationId: 'm1' })
  })

  it('shows no notice for the user’s own move, whose dialog listed them', async () => {
    startReturns(movedLeaving(refused))
    await orchestrator.trigger('Ubuntu', 'user')
    expect(orchestrator.list()[0]?.notice).toBeUndefined()
  })

  it('settles quietly when only conflicts are left, arming nothing and telling nothing', async () => {
    vi.mocked(ports.preview).mockResolvedValue({
      outcome: 'refused',
      code: 'wsl_move_nothing_new',
      refused: refused.slice(0, 1)
    })
    await orchestrator.trigger('Ubuntu', 'connect')
    const [settled] = orchestrator.list()
    expect(settled).toMatchObject({ state: { kind: 'idle' }, attempts: 0 })
    expect(settled?.notice).toBeUndefined()
    expect(settled?.toldOf).toBeUndefined()
    expect(ports.timers.filter((timer) => !timer.cancelled)).toHaveLength(0)
    // A day of nothing: no timer re-runs the preview.
    await ports.advance(24 * 60 * 60_000)
    expect(ports.preview).toHaveBeenCalledTimes(1)
    expect(ports.start).not.toHaveBeenCalled()
  })
})

describe('a skipped list in the sidecar', () => {
  let userDataPath: string
  beforeEach(() => {
    userDataPath = mkdtempSync(join(tmpdir(), 'wsl-move-skipped-notice-'))
  })
  afterEach(() => {
    rmSync(userDataPath, { recursive: true, force: true })
  })

  const roundTrip = (notice: unknown): WslMoveOrchestratorRecord['notice'] => {
    const store = createWslMoveOrchestratorStore(userDataPath, () => 42)
    store.load()
    const record = {
      distro: 'Ubuntu',
      state: { kind: 'done', migrationId: 'm1' },
      attempts: 0,
      appVersion: '1.0.0',
      updatedAt: 0,
      answer: null,
      notice
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a notice another build wrote, read back through the schema.
    store.save(new Map([[wslMoveJournalKey('Ubuntu'), record as WslMoveOrchestratorRecord]]))
    const read = createWslMoveOrchestratorStore(userDataPath, () => 42).load()
    return read.kind === 'readable'
      ? read.records.get(wslMoveJournalKey('Ubuntu'))?.notice
      : undefined
  }

  it('reads back what it saved', () => {
    const notice = {
      kind: 'moved',
      migrationId: 'm1',
      skipped: [{ id: 'app', reason: 'host-path-conflict' }],
      skippedMore: 2
    }
    expect(roundTrip(notice)).toEqual(notice)
  })

  it('reads an older notice without one as before', () => {
    expect(roundTrip({ kind: 'moved', migrationId: 'm1' })).toEqual({
      kind: 'moved',
      migrationId: 'm1'
    })
  })

  it('drops the count past a list it cannot read, which would understate it', () => {
    expect(
      roundTrip({
        kind: 'moved',
        migrationId: 'm1',
        skipped: [{ id: 'app', reason: 'later' }],
        skippedMore: 3
      })
    ).toEqual({ kind: 'moved', migrationId: 'm1' })
  })

  it('drops only a list it cannot read, keeping the notice', () => {
    expect(
      roundTrip({ kind: 'moved', migrationId: 'm1', skipped: [{ id: 'app', reason: 'later' }] })
    ).toEqual({ kind: 'moved', migrationId: 'm1' })
  })
})
