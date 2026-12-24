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
import { withWslMoveOwnMoveNotice, withWslMoveNotice } from './wsl-move-orchestrator-notice'
import { classifyWslMoveOutcome } from './wsl-move-orchestrator-outcome'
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

/** Whether Orca's own run, finding only `refused` left, would tell the user of it now. */
function earnsLeftBehind(record: WslMoveOrchestratorRecord): boolean {
  const outcome = classifyWslMoveOutcome({
    outcome: 'refused',
    code: 'wsl_move_nothing_new',
    refused
  })
  return (
    withWslMoveOwnMoveNotice(record, { ...record, state: { kind: 'idle' } }, outcome, {
      trigger: 'connect'
    }).notice?.kind === 'left-behind'
  )
}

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

  it('names a folder workspace it left for saved state it could not move', async () => {
    startReturns(
      movedLeaving([
        { kind: 'folder-workspace', id: 'notes', reason: 'saved-state-blocked', details: ['x'] }
      ])
    )
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(orchestrator.list()[0]?.notice).toMatchObject({
      skipped: [{ id: 'notes', kind: 'folder', reason: 'saved-state-blocked' }]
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
    // Not shown yet: the list is not told until the move is confirmed and the notice shows.
    expect(waiting?.toldSkipped).toBeUndefined()
    const confirmed = withWslMoveAutoMoveNoticeConfirmed(waiting!, 'm1')
    expect(confirmed.toldSkipped).toEqual({ ids: ['app', 'site-again'] })
    const shown = confirmed.notice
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

  it('shows no notice when the user’s own Retry moves projects', async () => {
    startReturns(movedLeaving(refused))
    await orchestrator.trigger('Ubuntu', 'user')
    expect(orchestrator.list()[0]?.notice).toBeUndefined()
  })

  const nothingNew = (left: WslMoveRefusedProject[]) =>
    vi.mocked(ports.preview).mockResolvedValue({
      outcome: 'refused',
      code: 'wsl_move_nothing_new',
      refused: left
    })
  const liveTimers = () => ports.timers.filter((timer) => !timer.cancelled)

  it('settles quietly when nothing it left is a path conflict', async () => {
    nothingNew(refused.slice(2))
    await orchestrator.trigger('Ubuntu', 'connect')
    const [settled] = orchestrator.list()
    expect(settled).toMatchObject({ state: { kind: 'idle' }, attempts: 0 })
    expect(settled?.notice).toBeUndefined()
    expect(liveTimers()).toHaveLength(0)
  })

  it('tells once when only conflicts are left, arming nothing', async () => {
    nothingNew(refused)
    await orchestrator.trigger('Ubuntu', 'connect')
    const [told] = orchestrator.list()
    expect(told).toMatchObject({
      state: { kind: 'idle' },
      attempts: 0,
      notice: {
        kind: 'left-behind',
        skipped: [
          { id: 'app', reason: 'host-path-conflict' },
          { id: 'site-again', reason: 'move-path-duplicate' }
        ]
      },
      toldSkipped: { ids: ['app', 'site-again'] }
    })
    expect(told?.toldOf).toBeUndefined()
    expect(liveTimers()).toHaveLength(0)
    await orchestrator.userAction('Ubuntu', 'notice-seen')
    // Later wakes find the same list: nothing told again, and no timer re-runs the preview.
    await orchestrator.trigger('Ubuntu', 'connect')
    await ports.advance(24 * 60 * 60_000)
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(orchestrator.list()[0]?.notice).toBeUndefined()
    expect(ports.preview).toHaveBeenCalledTimes(3)
    expect(liveTimers()).toHaveLength(0)
  })

  it('tells again when the list changes', async () => {
    nothingNew(refused.slice(0, 1))
    await orchestrator.trigger('Ubuntu', 'connect')
    await orchestrator.userAction('Ubuntu', 'notice-seen')
    nothingNew(refused)
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(orchestrator.list()[0]?.notice).toMatchObject({
      kind: 'left-behind',
      skipped: [{ id: 'app' }, { id: 'site-again' }]
    })
  })

  it('does not tell what a moved notice already listed', async () => {
    startReturns(movedLeaving(refused))
    await orchestrator.trigger('Ubuntu', 'connect')
    await orchestrator.userAction('Ubuntu', 'notice-seen')
    nothingNew(refused)
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(orchestrator.list()[0]?.notice).toBeUndefined()
  })

  it('tells a list again when another notice replaced it, which the window may never have shown', async () => {
    nothingNew(refused)
    await orchestrator.trigger('Ubuntu', 'connect')
    const told = orchestrator.list()[0]!
    const replaced = withWslMoveNotice(told, {
      kind: 'needs-attention',
      reason: 'manifest-too-large'
    })
    expect(replaced.toldSkipped).toBeUndefined()
    // The record as a later run reads it, the park's notice since dismissed.
    const { notice: _dismissed, ...later } = replaced
    expect(earnsLeftBehind(later)).toBe(true)
    // Control: dismissed without a replacement, the list stays told.
    const { notice: _seen, ...dismissed } = told
    expect(earnsLeftBehind(dismissed)).toBe(false)
  })

  it('keeps an unread moved notice, taking the newer list into it', async () => {
    startReturns(movedLeaving(refused.slice(0, 1)))
    await orchestrator.trigger('Ubuntu', 'connect')
    // A new conflict since: the next run finds nothing to move, the moved news still unread.
    nothingNew(refused)
    await orchestrator.trigger('Ubuntu', 'connect')
    const [kept] = orchestrator.list()
    expect(kept?.notice).toEqual({
      kind: 'moved',
      migrationId: 'm1',
      skipped: [
        { id: 'app', reason: 'host-path-conflict' },
        { id: 'site-again', reason: 'move-path-duplicate' }
      ]
    })
    expect(kept?.toldSkipped).toEqual({ ids: ['app', 'site-again'] })
  })

  it('never replaces an unread needs-attention notice on its own run, telling the list after it', () => {
    const attention: WslMoveOrchestratorRecord = {
      distro: 'Ubuntu',
      state: { kind: 'idle' },
      attempts: 0,
      appVersion: '1.0.0',
      updatedAt: 0,
      answer: null,
      notice: { kind: 'needs-attention', reason: 'manifest-too-large' },
      toldOf: 'manifest-too-large'
    }
    const outcome = classifyWslMoveOutcome({
      outcome: 'refused',
      code: 'wsl_move_nothing_new',
      refused
    })
    const next = withWslMoveOwnMoveNotice(attention, attention, outcome, { trigger: 'connect' })
    expect(next.notice).toEqual(attention.notice)
    expect(next.toldSkipped).toBeUndefined()
    const { notice: _dismissed, ...later } = next
    expect(earnsLeftBehind(later)).toBe(true)
    // The user's own Retry just acted: what stays replaces the park they acted on.
    const retried = withWslMoveOwnMoveNotice(attention, attention, outcome, { trigger: 'user' })
    expect(retried.notice).toMatchObject({ kind: 'left-behind' })
    expect(retried.toldSkipped).toEqual({ ids: ['app', 'site-again'] })
  })

  it('keeps the told list through the user’s own check that listed nothing', async () => {
    nothingNew(refused)
    await orchestrator.trigger('Ubuntu', 'connect')
    await orchestrator.userAction('Ubuntu', 'notice-seen')
    for (const code of ['wsl_move_unavailable', 'wsl_move_nothing_new'] as const) {
      vi.mocked(ports.preview).mockResolvedValueOnce({ outcome: 'refused', code })
      await orchestrator.trigger('Ubuntu', 'user')
      expect(orchestrator.list()[0]?.toldSkipped).toEqual({ ids: ['app', 'site-again'] })
    }
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(orchestrator.list()[0]?.notice).toBeUndefined()
  })

  it('tells the user’s own Check again what stays (it has no dialog), and later runs not again', async () => {
    nothingNew(refused)
    await orchestrator.trigger('Ubuntu', 'user')
    expect(orchestrator.list()[0]).toMatchObject({
      notice: { kind: 'left-behind', skipped: [{ id: 'app' }, { id: 'site-again' }] },
      toldSkipped: { ids: ['app', 'site-again'] }
    })
    await orchestrator.userAction('Ubuntu', 'notice-seen')
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(orchestrator.list()[0]?.notice).toBeUndefined()
  })

  it('marks nothing told for the user’s own move, which has no dialog to list it', async () => {
    startReturns(movedLeaving(refused))
    await orchestrator.trigger('Ubuntu', 'user')
    expect(orchestrator.list()[0]?.toldSkipped).toBeUndefined()
    nothingNew(refused)
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(orchestrator.list()[0]?.notice).toMatchObject({ kind: 'left-behind' })
  })

  it('forgets the told list once no conflict is left, so a returning one is told', async () => {
    nothingNew(refused)
    await orchestrator.trigger('Ubuntu', 'connect')
    await orchestrator.userAction('Ubuntu', 'notice-seen')
    vi.mocked(ports.preview).mockResolvedValueOnce({
      outcome: 'refused',
      code: 'wsl_move_unavailable'
    })
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(orchestrator.list()[0]?.toldSkipped).toEqual({ ids: ['app', 'site-again'] })
    nothingNew(refused.slice(2))
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(orchestrator.list()[0]?.toldSkipped).toBeUndefined()
    nothingNew(refused)
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(orchestrator.list()[0]?.notice).toMatchObject({ kind: 'left-behind' })
  })

  it('does not tell a list that only shrank, and tells a repo that comes back', async () => {
    nothingNew(refused)
    await orchestrator.trigger('Ubuntu', 'connect')
    await orchestrator.userAction('Ubuntu', 'notice-seen')
    nothingNew(refused.slice(0, 1))
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(orchestrator.list()[0]?.notice).toBeUndefined()
    expect(orchestrator.list()[0]?.toldSkipped).toEqual({ ids: ['app'] })
    nothingNew(refused)
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(orchestrator.list()[0]?.notice).toMatchObject({ kind: 'left-behind' })
  })

  it('tells a new conflict past the cap', async () => {
    const many = (count: number): WslMoveRefusedProject[] =>
      Array.from({ length: count }, (_, i) => ({
        kind: 'repo' as const,
        id: `r${String(i).padStart(2, '0')}`,
        reason: 'host-path-conflict'
      }))
    nothingNew(many(22))
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(orchestrator.list()[0]?.toldSkipped).toMatchObject({ more: 2 })
    await orchestrator.userAction('Ubuntu', 'notice-seen')
    nothingNew(many(23))
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(orchestrator.list()[0]?.notice).toMatchObject({ kind: 'left-behind', skippedMore: 3 })
  })

  it('keeps the told list sorted, so the same repos in another order are the same mark', async () => {
    nothingNew(refused.toReversed())
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(orchestrator.list()[0]?.toldSkipped).toEqual({ ids: ['app', 'site-again'] })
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

  const readBack = (notice: unknown, extra: object = {}): WslMoveOrchestratorRecord | undefined => {
    const store = createWslMoveOrchestratorStore(userDataPath, () => 42)
    store.load()
    const record = {
      distro: 'Ubuntu',
      state: { kind: 'done', migrationId: 'm1' },
      attempts: 0,
      appVersion: '1.0.0',
      updatedAt: 0,
      answer: null,
      notice,
      ...extra
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a notice another build wrote, read back through the schema.
    store.save(new Map([[wslMoveJournalKey('Ubuntu'), record as WslMoveOrchestratorRecord]]))
    const read = createWslMoveOrchestratorStore(userDataPath, () => 42).load()
    return read.kind === 'readable' ? read.records.get(wslMoveJournalKey('Ubuntu')) : undefined
  }
  const roundTrip = (notice: unknown) => readBack(notice)?.notice

  it('reads back a folder workspace left for its saved state', () => {
    const skipped = [{ id: 'notes', kind: 'folder', reason: 'saved-state-blocked' }]
    expect(roundTrip({ kind: 'left-behind', skipped })).toEqual({ kind: 'left-behind', skipped })
  })

  it('reads back which skipped list the user last saw', () => {
    const toldSkipped = { ids: ['app', 'site'], more: 4 }
    expect(readBack(undefined, { toldSkipped })?.toldSkipped).toEqual(toldSkipped)
  })

  it('reads back what it saved', () => {
    const notice = {
      kind: 'moved',
      migrationId: 'm1',
      skipped: [{ id: 'app', reason: 'host-path-conflict' }],
      skippedMore: 2
    }
    expect(roundTrip(notice)).toEqual(notice)
  })

  it('reads back a left-behind notice', () => {
    const notice = {
      kind: 'left-behind',
      skipped: [{ id: 'app', reason: 'move-path-duplicate' }]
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
