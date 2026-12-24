// A failed import rolls back; a forgotten checkout it released must stay out of the sidebar.
import { expect, it } from 'vitest'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { applyExternalWorktreeImport } from '../../../../../../shared/worktree/visibility/external-worktree-inbox'
import { importNewExternalWorktreeInboxPaths } from './new-external-worktrees-inbox-actions'

type ImportRow = Pick<
  Repo,
  'externalWorktreeInboxBaselinePaths' | 'importedExternalWorktreePaths' | 'forgottenWorktreePaths'
>

it('forgets a released checkout again when the import rolls back, keeping a forget made since', async () => {
  const row: ImportRow = { forgottenWorktreePaths: ['/wt/forgotten'] }
  const read = { ...row }
  let writes = 0
  await importNewExternalWorktreeInboxPaths({
    projectId: 'repo-a',
    repo: read,
    worktreePaths: ['/wt/forgotten', '/wt/new'],
    setInboxState: () => {},
    // The store's write path: the import delta, then the plain fields.
    updateRepo: async (_projectId, updates) => {
      const applied = { ...updates }
      applyExternalWorktreeImport(row, applied)
      Object.assign(row, applied)
      writes += 1
      if (writes === 1) {
        // Another window forgets a checkout while this import refreshes.
        row.forgottenWorktreePaths = [...(row.forgottenWorktreePaths ?? []), '/wt/other']
      }
      return true
    },
    fetchWorktrees: async () => false
  })
  expect(row.importedExternalWorktreePaths).toEqual([])
  expect(row.forgottenWorktreePaths).toEqual(['/wt/other', '/wt/forgotten'])
})

it('rolls back only the paths still owned by a failed import after a concurrent re-import', async () => {
  const row: ImportRow = { forgottenWorktreePaths: ['/wt/a', '/wt/b'] }
  const write = (updates: Parameters<typeof applyExternalWorktreeImport>[1]) => {
    applyExternalWorktreeImport(row, updates)
    Object.assign(row, updates)
  }
  await importNewExternalWorktreeInboxPaths({
    projectId: 'repo-a',
    repo: { ...row },
    worktreePaths: ['/wt/a', '/wt/b'],
    setInboxState: () => {},
    updateRepo: async (_projectId, updates) => {
      write({ ...updates })
      return true
    },
    fetchWorktrees: async () => {
      write({ importedExternalWorktreePathsBase: ['/wt/a/'], importedExternalWorktreePaths: [] })
      write({ importedExternalWorktreePathsBase: [], importedExternalWorktreePaths: ['/wt/a'] })
      row.externalWorktreeInboxBaselinePaths = ['/wt/a', '/wt/b', '/wt/new']
      return false
    }
  })
  expect(row.importedExternalWorktreePaths).toEqual(['/wt/a'])
  expect(row.forgottenWorktreePaths).toEqual(['/wt/b'])
  expect(row.externalWorktreeInboxBaselinePaths).toEqual(['/wt/a', '/wt/new'])
})
