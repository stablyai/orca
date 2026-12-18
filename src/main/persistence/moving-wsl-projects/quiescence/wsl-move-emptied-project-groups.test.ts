import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ProjectGroup } from '../../../../shared/project/groups/project-group-types'
import { wslMoveCutoverFixture } from '../../__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { seedWslMoveCutover } from '../../__fixtures__/wsl-mover/wsl-move-journal-seeding'
import { loadWslMoveFence } from './wsl-move-scope-guard'
import { withoutWslEmptiedProjectGroups } from './wsl-move-emptied-project-groups'

function group(id: string, parentGroupId: string | null = null): ProjectGroup {
  return {
    id,
    name: id,
    parentPath: null,
    parentGroupId,
    createdFrom: 'folder-scan',
    tabOrder: 0,
    isCollapsed: false,
    color: null,
    createdAt: 0,
    updatedAt: 0
  }
}

describe('local project groups after a committed WSL move', () => {
  let userDataPath: string
  let emptyPath: string
  beforeEach(() => {
    userDataPath = mkdtempSync(join(tmpdir(), 'wsl-emptied-groups-'))
    emptyPath = mkdtempSync(join(tmpdir(), 'wsl-emptied-groups-none-'))
    seedWslMoveCutover(
      userDataPath,
      wslMoveCutoverFixture('m0', 'retained', {}, { repoIds: ['moved-1', 'moved-2'] })
    )
    loadWslMoveFence(userDataPath)
  })
  afterEach(() => {
    loadWslMoveFence(emptyPath)
    rmSync(userDataPath, { recursive: true, force: true })
    rmSync(emptyPath, { recursive: true, force: true })
  })

  it('hides only groups the move emptied, with their emptied ancestors', () => {
    const groups = [
      group('emptied-parent'),
      group('emptied', 'emptied-parent'),
      group('mixed'),
      group('never-moved'),
      group('ssh-group')
    ]
    groups[4] = { ...groups[4], connectionId: 'ssh-1' }
    const repos = [
      { id: 'moved-1', projectGroupId: 'emptied' },
      { id: 'moved-2', projectGroupId: 'mixed' },
      { id: 'local', projectGroupId: 'mixed' },
      { id: 'moved-1', projectGroupId: 'ssh-group', connectionId: 'ssh-1' }
    ]
    const shown = withoutWslEmptiedProjectGroups(groups, repos, [])
    expect(shown.map((entry) => entry.id)).toEqual(['mixed', 'never-moved', 'ssh-group'])
  })
})
