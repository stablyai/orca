import { expect, it } from 'vitest'
import {
  getDefaultPersistedState,
  getDefaultWorkspaceSession
} from '../../../../../shared/orca-profiles/constants'
import { foldRepeatedEditorFiles } from '../../../../../shared/workspace-session/repeated-editor-files'
import type { PersistedOpenFile } from '../../../../../shared/workspace-session/workspace-session-state-types'
import { collectOrcadMigrationSourceWorkspaceSession } from '../sessions/orcad-source-workspace-session'
import {
  collectOrcadMigrationSourceDrafts,
  withRenamedOrcadMigrationDrafts
} from './orcad-source-draft-rename'

const WORKTREE = 'remote-repo::/srv/repo'
const SOURCE = { sshTargetId: 'ssh-prod', sshTargetGeneration: 1, targetLabel: 'Production' }

const file = (name: string, fields: Partial<PersistedOpenFile>): PersistedOpenFile => ({
  filePath: `/srv/repo/${name}`,
  relativePath: name,
  worktreeId: WORKTREE,
  language: 'typescript',
  ...fields
})

function savedState(files: PersistedOpenFile[]) {
  const state = getDefaultPersistedState('/home/user')
  state.repos = [
    {
      id: 'remote-repo',
      path: '/srv/repo',
      displayName: 'Remote',
      badgeColor: '#737373',
      addedAt: 1,
      connectionId: 'ssh-prod'
    }
  ]
  state.workspaceSessionsByHostId = {
    'ssh:ssh-prod': {
      ...getDefaultWorkspaceSession(),
      openFilesByWorktree: { [WORKTREE]: foldRepeatedEditorFiles(files) }
    }
  }
  return { state, catalog: { repositories: state.repos, projectGroups: [], folderWorkspaces: [] } }
}

it('keeps every unsaved text on this desktop and sends none to the server (#28302)', () => {
  const { state, catalog } = savedState([
    file('both.ts', { dirtyDraftContent: 'secret one' }),
    file('both.ts', { dirtyDraftContent: 'secret two' }),
    file('log.ts', { readOnly: true }),
    file('log.ts', { dirtyDraftContent: 'secret three' })
  ])

  const { payload, blockedItems } = collectOrcadMigrationSourceWorkspaceSession(
    state,
    SOURCE,
    catalog
  )
  expect(blockedItems).toEqual([])
  expect(payload?.openFilesByWorktree?.[WORKTREE]).toHaveLength(2)
  expect(JSON.stringify(payload)).not.toContain('secret')

  const renamed = withRenamedOrcadMigrationDrafts(
    getDefaultWorkspaceSession(),
    collectOrcadMigrationSourceDrafts(state, { source: SOURCE, payload: catalog }),
    'server'
  )
  const onServer = { runtimeEnvironmentId: 'server' }
  expect(renamed?.openFilesByWorktree?.[WORKTREE]).toEqual([
    file('both.ts', {
      ...onServer,
      dirtyDraftContent: 'secret one',
      strandedDrafts: [file('both.ts', { ...onServer, dirtyDraftContent: 'secret two' })]
    }),
    file('log.ts', { ...onServer, dirtyDraftContent: 'secret three' })
  ])
})

it('refuses the move while text of another host is stranded on a clean tab (#28302)', () => {
  const { state, catalog } = savedState([
    file('a.ts', {}),
    file('a.ts', { dirtyDraftContent: 'theirs', externalSshTargetId: 'box' })
  ])
  expect(collectOrcadMigrationSourceWorkspaceSession(state, SOURCE, catalog).blockedItems).toEqual([
    'unsaved changes to /srv/repo/a.ts in /srv/repo: save or discard them'
  ])
})
