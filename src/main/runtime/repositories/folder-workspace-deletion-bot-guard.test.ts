import { existsSync } from 'node:fs'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
import { deleteFolderWorkspaceRow } from './folder-workspace-deletion'
import type { RuntimeProjectGroupDependencies } from './runtime-project-group-contract'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import { withCatalogReads } from '../construction/test-context/catalog-reads-fixture'

function createDeps(args: {
  folderWorkspaceId: string
  botFolderWorkspaceId?: string
  botGroupFolderWorkspaceId?: string
  savedFiles?: object[]
  /** The project folder, whose orca.yaml holds the archive script. */
  projectPath?: string
}) {
  const removeFolderWorkspace = vi.fn(() => true)
  const rawStore = {
    getFolderWorkspaces: () => [
      {
        id: args.folderWorkspaceId,
        projectGroupId: 'group-1',
        name: 'Home',
        folderPath: args.projectPath ?? '/tmp/home'
      }
    ],
    getProjectGroups: () =>
      args.projectPath ? [{ id: 'group-1', name: 'Project', parentPath: args.projectPath }] : [],
    getBots: () =>
      args.botFolderWorkspaceId
        ? [{ id: 'bot-1', folderWorkspaceId: args.botFolderWorkspaceId }]
        : [],
    getWorkspaceSessionHostIds: () => ['local'],
    getWorkspaceSession: () => ({
      openFilesByWorktree: { [`folder:${args.folderWorkspaceId}`]: args.savedFiles ?? [] }
    }),
    removeFolderWorkspace
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal test double implementing only the RuntimeStore methods read by deleteFolderWorkspaceRow.
  const store = withCatalogReads(rawStore) as unknown as RuntimeStore

  const deps: RuntimeProjectGroupDependencies = {
    getStore: () => store,
    resolveRepo: vi.fn(),
    notifyReposChanged: vi.fn(),
    assertNoLiveChildWorker: vi.fn(),
    resolveFolderConnectionId: () => null,
    teardownFolderWorkspacePtys: vi.fn(async () => undefined),
    acquireFileWatcherRemoval: vi.fn(async () => ({ finish: async () => undefined })),
    cleanupRemovedFolderWorkspaceState: vi.fn(),
    emitWorktreeLifecycle: vi.fn(),
    isBotGroupHome: (id) => id === args.botGroupFolderWorkspaceId
  }
  return { deps, removeFolderWorkspace }
}

describe('deleteFolderWorkspaceRow bot home guard', () => {
  it('refuses direct deletion of a bot home folder workspace', async () => {
    const { deps, removeFolderWorkspace } = createDeps({
      folderWorkspaceId: 'fw-bot',
      botFolderWorkspaceId: 'fw-bot'
    })
    await expect(deleteFolderWorkspaceRow(deps, 'fw-bot', {})).rejects.toThrow(
      'Cannot delete a bot home folder workspace directly. Delete the bot instead.'
    )
    expect(removeFolderWorkspace).not.toHaveBeenCalled()
  })

  it('allows internal bot teardown with allowBotHome', async () => {
    const { deps, removeFolderWorkspace } = createDeps({
      folderWorkspaceId: 'fw-bot',
      botFolderWorkspaceId: 'fw-bot'
    })
    await expect(
      deleteFolderWorkspaceRow(deps, 'fw-bot', { allowBotHome: true, discardUnsavedDrafts: true })
    ).resolves.toEqual({ deleted: true })
    expect(removeFolderWorkspace).toHaveBeenCalledWith('fw-bot')
  })
})

describe('deleteFolderWorkspaceRow confirmed drafts', () => {
  const NOTE = { filePath: '/tmp/home/note.txt', dirtyDraftContent: 'named' }
  const confirmedDrafts = [{ filePath: NOTE.filePath, text: 'named' }]

  it('removes a folder whose saved texts were all confirmed', async () => {
    const { deps, removeFolderWorkspace } = createDeps({
      folderWorkspaceId: 'fw',
      savedFiles: [NOTE]
    })
    await expect(deleteFolderWorkspaceRow(deps, 'fw', { confirmedDrafts })).resolves.toEqual({
      deleted: true
    })
    expect(removeFolderWorkspace).toHaveBeenCalledWith('fw')
  })

  it.each([
    ['a newer text of the named file', [{ ...NOTE, dirtyDraftContent: 'newer' }]],
    ['the same text in another file', [NOTE, { ...NOTE, filePath: '/tmp/home/other.txt' }]],
    [
      'a second text waiting on the named file',
      [{ ...NOTE, strandedDrafts: [{ ...NOTE, dirtyDraftContent: 'second' }] }]
    ]
  ])('refuses while main holds %s', async (_name, savedFiles) => {
    const { deps, removeFolderWorkspace } = createDeps({ folderWorkspaceId: 'fw', savedFiles })
    await expect(deleteFolderWorkspaceRow(deps, 'fw', { confirmedDrafts })).rejects.toThrow(
      'Unsaved editor changes.'
    )
    expect(removeFolderWorkspace).not.toHaveBeenCalled()
  })
})

it('runs only the archive script whose hash was approved', async () => {
  const projectPath = await mkdtemp(join(tmpdir(), 'orca-folder-archive-'))
  try {
    await writeFile(join(projectPath, 'orca.yaml'), 'scripts:\n  archive: echo new > ran.txt\n')
    const { deps, removeFolderWorkspace } = createDeps({ folderWorkspaceId: 'fw', projectPath })
    const remove = (approvedArchiveHash: string) =>
      deleteFolderWorkspaceRow(deps, 'fw', { runHooks: true, approvedArchiveHash })

    // sha256 of "echo old > ran.txt"
    await expect(
      remove('d790d7338f65490a02a77c69cc29d6f36b6ee86c96695dc1a61a080bc03b0bc9')
    ).rejects.toThrow('orca.yaml changed after you approved it')
    await writeFile(join(projectPath, 'orca.yaml'), 'scripts:\n  archive: "echo new\n')
    await expect(
      remove('a75b9b8d9b8dc91e2c7f216318add050f2e94050db397eb448a45a7905c89760')
    ).rejects.toThrow("orca.yaml can't be read")
    await writeFile(join(projectPath, 'orca.yaml'), 'scripts:\n  archive: echo new > ran.txt\n')
    expect(existsSync(join(projectPath, 'ran.txt'))).toBe(false)
    expect(deps.teardownFolderWorkspacePtys).not.toHaveBeenCalled()
    expect(removeFolderWorkspace).not.toHaveBeenCalled()

    // sha256 of "echo new > ran.txt"
    await expect(
      remove('a75b9b8d9b8dc91e2c7f216318add050f2e94050db397eb448a45a7905c89760')
    ).resolves.toMatchObject({ deleted: true })
    expect(existsSync(join(projectPath, 'ran.txt'))).toBe(true)
  } finally {
    await removeTree(projectPath)
  }
})
