import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { WslMoveCutoverPhase } from '../../../../shared/wsl-move/wsl-move-cutover'
import { wslMoveCutoverFixture } from '../../__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { seedWslMoveCutover } from '../../__fixtures__/wsl-mover/wsl-move-journal-seeding'
import { assertWslMoveProjectWritable, loadWslMoveFence } from './wsl-move-scope-guard'

describe('refusing an edit to a moving or moved project', () => {
  let userDataPath: string
  let emptyPath: string
  beforeEach(() => {
    userDataPath = mkdtempSync(join(tmpdir(), 'wsl-move-refusal-'))
    emptyPath = mkdtempSync(join(tmpdir(), 'wsl-move-refusal-none-'))
  })
  afterEach(() => {
    loadWslMoveFence(emptyPath)
    rmSync(userDataPath, { recursive: true, force: true })
    rmSync(emptyPath, { recursive: true, force: true })
  })

  function seed(phase: WslMoveCutoverPhase): () => void {
    seedWslMoveCutover(userDataPath, wslMoveCutoverFixture('move-1', phase))
    loadWslMoveFence(userDataPath)
    return () => assertWslMoveProjectWritable(undefined, { repoId: 'repo-1' })
  }

  it('asks for a retry while the move is still running', () => {
    expect(seed('source-fenced')).toThrow(/Try again when the move finishes/)
  })

  // A retry never succeeds once the WSL host owns the project.
  it('names the WSL host instead of a retry once the move committed', () => {
    expect(seed('retained')).toThrow(
      'This project now runs on its Ubuntu WSL host, so make this change there. Its copy on this computer stays read-only. From the CLI, target that host.'
    )
  })
})
