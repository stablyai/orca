import { expect, it } from 'vitest'
import type { OpenFile } from '../types/open-file'
import { refreshExistingOpenFile } from './open-file-existing-tab-refresh'

type TurnDiff = NonNullable<OpenFile['turnDiff']>

const FIRST_TURN: TurnDiff = { beforeOid: 'a'.repeat(40), afterOid: 'b'.repeat(40) }
const SECOND_TURN: TurnDiff = { beforeOid: 'c'.repeat(40), afterOid: 'd'.repeat(40) }
const SECOND_TURN_TO_WORKING_TREE: TurnDiff = { beforeOid: 'c'.repeat(40), afterOid: null }

function turnDiffTab(turnDiff: TurnDiff): OpenFile {
  return {
    id: 'turn-tab',
    filePath: '/repo/src/x.ts',
    relativePath: 'src/x.ts',
    worktreeId: 'wt-1',
    language: 'typescript',
    isDirty: false,
    mode: 'diff',
    readOnly: true,
    diffSource: 'turn',
    turnDiff
  }
}

function reopen(existing: OpenFile, turnDiff: TurnDiff) {
  return refreshExistingOpenFile({
    existing,
    file: turnDiffTab(turnDiff),
    options: undefined,
    isPreview: false,
    runtimeEnvironmentId: null,
    operationProvenance: undefined
  })
}

it('reloads a turn diff when its tab is reopened for another turn or for the working tree', () => {
  // Arrange
  const firstTurn = turnDiffTab(FIRST_TURN)

  // Act
  const secondTurn = reopen(firstTurn, SECOND_TURN)

  // Assert
  expect(secondTurn?.diffContentReloadNonce).toBe(1)
  expect(secondTurn?.turnDiff).toEqual(SECOND_TURN)

  // The same turn again leaves the loaded diff alone.
  expect(reopen(secondTurn!, SECOND_TURN)).toBeNull()

  const toWorkingTree = reopen(secondTurn!, SECOND_TURN_TO_WORKING_TREE)
  expect(toWorkingTree?.diffContentReloadNonce).toBe(2)
})
