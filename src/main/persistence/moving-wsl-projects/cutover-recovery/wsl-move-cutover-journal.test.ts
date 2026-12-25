import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { wslMoveCutoverFixture as cutover } from '../../__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { seedWslMoveCutover } from '../../__fixtures__/wsl-mover/wsl-move-journal-seeding'
import {
  listWslMoveCutovers,
  readWslMoveChainSummary,
  removeWslMoveCutover,
  writeWslMoveCutover,
  wslMoveJournalDirectory
} from './wsl-move-cutover-journal'
import { resetWslMoveDesktopRewriteStoresForTests } from '../desktop-state/wsl-move-desktop-rewrite-stores'
import { releaseWslMoveCutoverProjects } from './wsl-move-released-projects'

let userDataPath: string
beforeEach(() => {
  userDataPath = mkdtempSync(join(tmpdir(), 'wsl-move-journal-'))
})
afterEach(() => {
  resetWslMoveDesktopRewriteStoresForTests()
  rmSync(userDataPath, { recursive: true, force: true })
})

const journalPath = (id: string) => join(wslMoveJournalDirectory(userDataPath), `${id}.json`)

describe('WSL move journal', () => {
  it('keeps the last commit distinct from an interrupted successor and rereads its removal', () => {
    const first = cutover('move-z', 'retained')
    const next = cutover('move-a', 'prepared', { supersedesMigrationId: 'move-z' })
    seedWslMoveCutover(userDataPath, first)
    const read = () => readWslMoveChainSummary(userDataPath, first.journalKey)
    expect(read()).toEqual({ headPhase: 'retained', finished: { migrationId: 'move-z' } })
    seedWslMoveCutover(userDataPath, next)
    expect(read()).toEqual({ headPhase: 'prepared', finished: { migrationId: 'move-z' } })
    removeWslMoveCutover(userDataPath, 'move-a')
    expect(read()).toEqual({ headPhase: 'retained', finished: { migrationId: 'move-z' } })
  })

  it('refuses a later phase whose record is missing or was lifted, or that skips a phase', () => {
    expect(() => writeWslMoveCutover(userDataPath, cutover('move-1', 'source-fenced'))).toThrow(
      'wsl_move_record_missing'
    )
    seedWslMoveCutover(userDataPath, cutover('move-1', 'source-fenced'))
    removeWslMoveCutover(userDataPath, 'move-1')
    expect(() => writeWslMoveCutover(userDataPath, cutover('move-1', 'quiesced'))).toThrow(
      'wsl_move_record_missing'
    )
    expect(listWslMoveCutovers(userDataPath)).toEqual([])
    writeWslMoveCutover(userDataPath, cutover('move-1', 'prepared'))
    expect(() => writeWslMoveCutover(userDataPath, cutover('move-1', 'quiesced'))).toThrow(
      'wsl_move_phase_skipped'
    )
  })

  it('keeps released projects: they never shrink and only a finished move takes them', () => {
    const released = { repoIds: ['repo-1'], folderWorkspaceIds: [] }
    expect(() =>
      writeWslMoveCutover(userDataPath, cutover('move-1', 'prepared', { released }))
    ).toThrow('wsl_move_ledger_changed')
    const scope = { repoIds: ['repo-1', 'repo-2'] }
    seedWslMoveCutover(userDataPath, cutover('move-1', 'retained', {}, scope))
    releaseWslMoveCutoverProjects(userDataPath, 'move-1', [{ kind: 'repo', id: 'repo-1' }])
    const [record] = listWslMoveCutovers(userDataPath)
    expect(record.released).toEqual(released)
    const { released: _dropped, ...stale } = record
    expect(() => writeWslMoveCutover(userDataPath, stale)).toThrow('wsl_move_ledger_changed')
    const debian = cutover('move-2', 'client-rewritten', {}, scope, undefined, 'Debian')
    seedWslMoveCutover(userDataPath, debian)
    expect(() => writeWslMoveCutover(userDataPath, { ...debian, released })).toThrow(
      'wsl_move_ledger_changed'
    )
  })

  it('fails closed on a manifest edited without re-signing it', () => {
    const record = cutover()
    const edited = {
      ...record,
      manifest: {
        ...record.manifest,
        source: { ...record.manifest.source, scopeRepoIds: ['repo-2'] },
        payload: {
          ...record.manifest.payload,
          repositories: [{ ...record.manifest.payload.repositories[0], id: 'repo-2' }]
        }
      }
    }
    mkdirSync(wslMoveJournalDirectory(userDataPath), { recursive: true })
    writeFileSync(journalPath('move-1'), JSON.stringify(edited))
    expect(() => listWslMoveCutovers(userDataPath)).toThrow('stay fenced')
  })

  // Undo and host-health telemetry read who started the move from its record.
  it('keeps the move initiator, and reads an unknown one as absent', () => {
    writeWslMoveCutover(userDataPath, { ...cutover('move-1', 'prepared'), initiator: 'auto' })
    expect(listWslMoveCutovers(userDataPath)[0]?.initiator).toBe('auto')
    mkdirSync(wslMoveJournalDirectory(userDataPath), { recursive: true })
    writeFileSync(
      journalPath('move-1'),
      JSON.stringify({ ...cutover('move-1', 'prepared'), initiator: 'robot' })
    )
    expect(listWslMoveCutovers(userDataPath)[0]?.initiator).toBeUndefined()
  })
})
