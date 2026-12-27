// A failed import rolls back; a forgotten checkout it released must stay out of the sidebar.
import { expect, it } from 'vitest'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { getRepoHostIdentity } from '../../../../../../shared/repository/repo-host-identity'
import { applyExternalWorktreeImport } from '../../../../../../shared/worktree/visibility/external-worktree-inbox'
import {
  importNewExternalWorktreeInboxPaths,
  retryInboxConfirmations,
  type NewExternalWorktreesInboxActionState
} from './new-external-worktrees-inbox-actions'

type ImportRow = Pick<
  Repo,
  'externalWorktreeInboxBaselinePaths' | 'importedExternalWorktreePaths' | 'forgottenWorktreePaths'
>

it.each([1, 2])('retains a refreshed import after %i lost confirmations', async (failures) => {
  const row: ImportRow = { forgottenWorktreePaths: ['/wt/task'] }
  const states: (NewExternalWorktreesInboxActionState | null)[] = []
  const confirmations: string[] = []
  const projectId = `confirm-${failures}`
  let batch: string | undefined
  const updateRepo = async (
    _id: string,
    updates: Parameters<typeof applyExternalWorktreeImport>[1]
  ) => {
    if (updates.importedExternalWorktreePaths) {
      batch = updates.externalWorktreeImportId
    } else if (updates.externalWorktreeImportId) {
      confirmations.push(updates.externalWorktreeImportId)
      if (confirmations.length <= failures) {
        return false
      }
    }
    const applied = { ...updates }
    applyExternalWorktreeImport(row, applied)
    Object.assign(row, applied)
    return true
  }
  await importNewExternalWorktreeInboxPaths({
    projectId,
    repo: { ...row },
    worktreePaths: ['/wt/task'],
    setInboxState: (_, state) => states.push(state),
    updateRepo,
    fetchWorktrees: async () => true
  })
  expect(row.importedExternalWorktreePaths).toEqual(['/wt/task'])
  expect(confirmations).toEqual([batch, batch])
  if (failures === 1) {
    expect(states.at(-1)).toBeNull()
  } else {
    expect(states.at(-1)).toMatchObject({ pending: false, error: expect.any(String) })
    const otherHost = getRepoHostIdentity({ id: projectId, connectionId: 'elsewhere' })
    await retryInboxConfirmations(otherHost, projectId, updateRepo)
    expect(confirmations).toHaveLength(2)
    const scope = getRepoHostIdentity({ id: projectId })
    expect(await retryInboxConfirmations(scope, projectId, updateRepo)).toBe(true)
    await retryInboxConfirmations(scope, projectId, updateRepo)
    expect(confirmations).toEqual([batch, batch, batch])
  }
})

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

it.each(['import response', 'rollback request', 'rollback response', 'confirmation response'])(
  'settles the original batch after a lost %s',
  async (loss) => {
    const path = '/wt/task'
    const row: ImportRow = {
      forgottenWorktreePaths: [path],
      importedExternalWorktreePaths: ['/wt/other'],
      externalWorktreeInboxBaselinePaths: ['/wt/seen']
    }
    const original = { ...row }
    let dropped = false
    const apply = (updates: Parameters<typeof applyExternalWorktreeImport>[1]) => {
      const patch = { ...updates }
      applyExternalWorktreeImport(row, patch)
      Object.assign(row, patch)
    }
    const success = loss === 'confirmation response'
    await importNewExternalWorktreeInboxPaths({
      projectId: loss,
      repo: { ...row },
      worktreePaths: [path],
      setInboxState: () => {},
      fetchWorktrees: async () => success,
      updateRepo: async (_, updates) => {
        const rollback = !!updates.forgottenWorktreePathsRestore
        if (!dropped && rollback && loss === 'rollback request') {
          dropped = true
          return false
        }
        apply(updates)
        const response = rollback
          ? 'rollback response'
          : updates.importedExternalWorktreePaths
            ? 'import response'
            : 'confirmation response'
        if (dropped || response !== loss) {
          return true
        }
        dropped = true
        if (loss === 'rollback response') {
          // A worker reimports the path before the caller learns of the timeout.
          apply({
            importedExternalWorktreePathsBase: [],
            importedExternalWorktreePaths: [path],
            preserveForgottenWorktreePaths: true
          })
        }
        return false
      }
    })
    expect(dropped).toBe(true)
    if (success) {
      expect(row).toEqual({
        importedExternalWorktreePaths: ['/wt/other', path],
        forgottenWorktreePaths: [],
        externalWorktreeInboxBaselinePaths: ['/wt/seen', path]
      })
    } else {
      expect(row).toEqual({
        ...original,
        importedExternalWorktreePaths:
          loss === 'rollback response' ? ['/wt/other', path] : ['/wt/other']
      })
    }
  }
)
