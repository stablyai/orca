import { expect, it } from 'vitest'
import { buildEditorSessionData } from '@/lib/workspace/persistence/workspace-session'
import { withoutRecoveredStrandedDrafts } from '@/lib/workspace/persistence/stranded-editor-drafts'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import { loadWorkspaceLayout } from '#shared/workspace-layout/persistence/workspace-layout-load'
import { nameBasedLoadContext } from '#shared/workspace-layout/persistence/workspace-layout-minted-ids'
import { saveWorkspaceLayout } from '#shared/workspace-layout/persistence/workspace-layout-save'
import {
  editorTabFile,
  holdsEditorFileId
} from '#shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import { sessionTabsListNoRow } from '#shared/workspace-layout/published-layout/session-tabs-rowless-tabs'
import { parseWorkspaceSessionSalvaging } from '#shared/workspace-session/workspace-session-salvage'
import { keepUnsavedDrafts } from '#shared/workspace-session/workspace-session-draft-retention'
import { adoptStrandedHostPartitionSession } from '#shared/workspace-session/workspace-session-stranded-partition-adoption'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import type { PersistedOpenFile } from '#shared/workspace-session/workspace-session-state-types'
import type { OpenFile } from '../types/open-file'
import { buildOwnedEditorFileId, resolveEditorFileIdForOwner } from '../file-ids/editor-file-ids'
import { buildHydratedEditorSessionState } from './hydrated-editor-session-state'
import { holdsMovedEdit } from './moved-project-edits'

const WORKTREE = 'repo::/repo'

const record = (fields: Partial<PersistedOpenFile>): PersistedOpenFile => ({
  filePath: '/repo/index.ts',
  relativePath: 'index.ts',
  worktreeId: WORKTREE,
  language: 'typescript',
  ...fields
})

const session = (files: PersistedOpenFile[]) => ({
  ...getDefaultWorkspaceSession(),
  openFilesByWorktree: { [WORKTREE]: files }
})

const hydrate = (files: PersistedOpenFile[]) =>
  buildHydratedEditorSessionState(session(files), new Set([WORKTREE]), WORKTREE).state

type Hydrated = ReturnType<typeof hydrate>

/** The window's save through main's loader, serializer and the disk schema. */
function restart(state: Hydrated): Hydrated {
  const saved = buildEditorSessionData(
    state.openFiles,
    state.editorDrafts,
    {},
    {},
    {},
    state.strandedEditorDrafts
  )
  const stored = saveWorkspaceLayout(
    loadWorkspaceLayout(
      'local',
      session(saved.openFilesByWorktree?.[WORKTREE] ?? []),
      nameBasedLoadContext()
    )
  )
  const parsed = parseWorkspaceSessionSalvaging(JSON.parse(JSON.stringify(stored)))
  if (!parsed.ok) {
    throw new Error(parsed.error)
  }
  return hydrate(parsed.value.openFilesByWorktree?.[WORKTREE] ?? [])
}

const texts = (state: Hydrated) => ({
  tabs: state.openFiles.map((file) => state.editorDrafts[file.id]),
  stranded: (state.strandedEditorDrafts[WORKTREE] ?? []).map((file) => file.dirtyDraftContent)
})

it('keeps every divergent draft of one file until it is recovered (#28302)', () => {
  const first = hydrate([
    record({ dirtyDraftContent: 'one', lastKnownDiskSignature: 'base' }),
    record({ dirtyDraftContent: 'two' }),
    record({ dirtyDraftContent: 'one' }),
    record({ dirtyDraftContent: 'three' })
  ])
  expect(texts(first)).toEqual({ tabs: ['one'], stranded: ['two', 'three'] })

  const second = restart(restart(first))
  expect(texts(second)).toEqual({ tabs: ['one'], stranded: ['two', 'three'] })
  expect(second.openFiles[0]?.lastKnownDiskSignature).toBe('base')

  const [two] = second.strandedEditorDrafts[WORKTREE]!
  const recovered = {
    ...second,
    strandedEditorDrafts: withoutRecoveredStrandedDrafts(
      second.strandedEditorDrafts,
      new Set([two!])
    )
  }
  expect(texts(restart(recovered))).toEqual({ tabs: ['one'], stranded: ['three'] })
})

it('gives a clean or read-only record no text that belongs to another host', () => {
  const clean = hydrate([record({}), record({ dirtyDraftContent: 'mine' })])
  expect(texts(clean)).toEqual({ tabs: ['mine'], stranded: [] })

  const otherHost = hydrate([
    record({}),
    record({ dirtyDraftContent: 'on ssh', externalSshTargetId: 'box' })
  ])
  expect(texts(restart(otherHost))).toEqual({ tabs: [undefined], stranded: ['on ssh'] })
  expect(restart(otherHost).strandedEditorDrafts[WORKTREE]?.[0]?.externalSshTargetId).toBe('box')

  const log = hydrate([record({ readOnly: true }), record({ dirtyDraftContent: 'edit' })])
  expect(texts(restart(log))).toEqual({ tabs: [undefined], stranded: ['edit'] })

  const twoOwners = hydrate([
    record({ dirtyDraftContent: 'local' }),
    record({ dirtyDraftContent: 'remote', runtimeEnvironmentId: 'server' })
  ])
  expect(texts(restart(twoOwners))).toEqual({ tabs: ['local', 'remote'], stranded: [] })
})

it("strands a moved project's unsaved file that no tab of its workspace shows", () => {
  const unmoved = record({ dirtyDraftContent: 'moved', runtimeEnvironmentId: 'server' })
  const file: PersistedOpenFile = { ...unmoved, fromProjectMove: true }
  const hydrateWithTabs = (entityIds: string[], listedAs = WORKTREE, saved = file) =>
    buildHydratedEditorSessionState(
      {
        ...session([saved]),
        unifiedTabs: {
          [listedAs]: entityIds.map((entityId, sortOrder) => ({
            id: entityId,
            entityId,
            groupId: 'g1',
            worktreeId: WORKTREE,
            contentType: 'editor',
            label: 'index.ts',
            customLabel: null,
            color: null,
            sortOrder,
            createdAt: 0
          }))
        }
      },
      new Set([WORKTREE]),
      WORKTREE
    ).state
  expect(texts(hydrateWithTabs([]))).toEqual({ tabs: [], stranded: ['moved'] })
  const owned = buildOwnedEditorFileId(file.filePath, WORKTREE, 'server')
  expect(texts(hydrateWithTabs([owned]))).toEqual({ tabs: ['moved'], stranded: [] })
  const longerName = buildOwnedEditorFileId(`${file.filePath}x`, WORKTREE, 'server')
  expect(texts(hydrateWithTabs([longerName]))).toEqual({ tabs: [], stranded: ['moved'] })
  // The layout may list the workspace later: until then nothing says the file has no tab.
  expect(texts(hydrateWithTabs([], 'repo::/other'))).toEqual({ tabs: ['moved'], stranded: [] })
  // Any other draft keeps its file: a crash can leave the saved layout older than the draft.
  expect(texts(hydrateWithTabs([], WORKTREE, unmoved))).toEqual({ tabs: ['moved'], stranded: [] })
})

it('still knows after a restart which unsaved text came with a project move', () => {
  const heldAfterRestart = (file: PersistedOpenFile): boolean[] => {
    const parsed = parseWorkspaceSessionSalvaging(JSON.parse(JSON.stringify(session([file]))))
    if (!parsed.ok) {
      throw new Error(parsed.error)
    }
    const state = hydrate(parsed.value.openFilesByWorktree?.[WORKTREE] ?? [])
    return state.openFiles.map((open) => holdsMovedEdit(open, state.editorDrafts))
  }
  const typed = record({ dirtyDraftContent: 'text', runtimeEnvironmentId: 'server' })
  expect(heldAfterRestart({ ...typed, fromProjectMove: true })).toEqual([true])
  expect(heldAfterRestart(typed)).toEqual([false])
})

it('resolves SSH-qualified edit IDs in layout matchers, avoids rowless classification, and restores matching OpenFile IDs across restart', () => {
  const twinWorktree = 'folder:twin-ssh'
  const filePath = '/srv/shared/README.md'
  const fileAOpen: OpenFile = {
    id: filePath,
    filePath,
    relativePath: 'README.md',
    worktreeId: twinWorktree,
    language: 'markdown',
    isDirty: false,
    runtimeEnvironmentId: null,
    executionHostId: 'ssh:ssh-a',
    mode: 'edit'
  }
  const sshBId = resolveEditorFileIdForOwner(
    { openFiles: [fileAOpen] },
    filePath,
    twinWorktree,
    null,
    ['edit'],
    'ssh:ssh-b'
  )
  expect(sshBId).toBe(buildOwnedEditorFileId(filePath, twinWorktree, null, 'ssh:ssh-b'))

  const persistedA: PersistedOpenFile = {
    filePath,
    relativePath: 'README.md',
    worktreeId: twinWorktree,
    language: 'markdown',
    runtimeEnvironmentId: null,
    executionHostId: 'ssh:ssh-a'
  }
  const persistedB: PersistedOpenFile = {
    filePath,
    relativePath: 'README.md',
    worktreeId: twinWorktree,
    language: 'markdown',
    runtimeEnvironmentId: null,
    executionHostId: 'ssh:ssh-b',
    dirtyDraftContent: 'draft on ssh-b'
  }
  const tabA: Tab = {
    id: 'tab-ssh-a',
    entityId: filePath,
    groupId: 'g1',
    worktreeId: twinWorktree,
    contentType: 'editor',
    label: 'README.md',
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 1
  }
  const tabB: Tab = {
    id: 'tab-ssh-b',
    entityId: sshBId,
    groupId: 'g1',
    worktreeId: twinWorktree,
    contentType: 'editor',
    label: 'README.md',
    customLabel: null,
    color: null,
    sortOrder: 1,
    createdAt: 2
  }
  const savedBeforeRestart = {
    ...getDefaultWorkspaceSession(),
    openFilesByWorktree: { [twinWorktree]: [persistedA, persistedB] },
    unifiedTabs: { [twinWorktree]: [tabA, tabB] },
    tabGroups: {
      [twinWorktree]: [
        {
          id: 'g1',
          worktreeId: twinWorktree,
          activeTabId: tabB.id,
          tabOrder: [tabA.id, tabB.id]
        }
      ]
    },
    activeGroupIdByWorktree: { [twinWorktree]: 'g1' }
  }

  // 1. Shared layout matcher & rowless-tab detector resolve both the bare ssh:a tab and SSH-qualified ssh:b tab.
  const loaded = loadWorkspaceLayout('local', savedBeforeRestart, nameBasedLoadContext())
  const layoutWorkspace = loaded.layout.workspaces[twinWorktree]!
  expect(holdsEditorFileId(layoutWorkspace, sshBId)).toBe(true)
  expect(editorTabFile(layoutWorkspace, sshBId)?.executionHostId).toBe('ssh:ssh-b')
  expect(editorTabFile(layoutWorkspace, filePath)?.executionHostId).toBe('ssh:ssh-a')
  expect(sessionTabsListNoRow({ kind: 'editor', entityId: sshBId }, layoutWorkspace)).toBe(false)
  expect(sessionTabsListNoRow({ kind: 'editor', entityId: filePath }, layoutWorkspace)).toBe(false)

  // 2. Round-tripping through saveWorkspaceLayout + disk schema preserves executionHostId and restores matching OpenFile IDs.
  const serialized = saveWorkspaceLayout(loaded)
  const parsed = parseWorkspaceSessionSalvaging(JSON.parse(JSON.stringify(serialized)))
  expect(parsed.ok).toBe(true)
  if (!parsed.ok) {
    throw new Error(parsed.error)
  }
  const restoredBoth = buildHydratedEditorSessionState(
    parsed.value,
    new Set([twinWorktree]),
    twinWorktree
  ).state
  expect(restoredBoth.openFiles.map((f) => ({ id: f.id, host: f.executionHostId }))).toEqual([
    { id: filePath, host: 'ssh:ssh-a' },
    { id: sshBId, host: 'ssh:ssh-b' }
  ])
  expect(restoredBoth.editorDrafts[sshBId]).toBe('draft on ssh-b')

  // 3. Even if the bare-path peer closed before restart, the lone SSH-qualified tab still resolves and restores its exact ID.
  const onlyBSession = {
    ...savedBeforeRestart,
    openFilesByWorktree: { [twinWorktree]: [persistedB] },
    unifiedTabs: { [twinWorktree]: [tabB] },
    tabGroups: {
      [twinWorktree]: [
        {
          id: 'g1',
          worktreeId: twinWorktree,
          activeTabId: tabB.id,
          tabOrder: [tabB.id]
        }
      ]
    }
  }
  const loadedOnlyB = loadWorkspaceLayout('local', onlyBSession, nameBasedLoadContext())
  const onlyBWorkspace = loadedOnlyB.layout.workspaces[twinWorktree]!
  expect(holdsEditorFileId(onlyBWorkspace, sshBId)).toBe(true)
  expect(editorTabFile(onlyBWorkspace, sshBId)?.executionHostId).toBe('ssh:ssh-b')
  expect(sessionTabsListNoRow({ kind: 'editor', entityId: sshBId }, onlyBWorkspace)).toBe(false)

  const parsedOnlyB = parseWorkspaceSessionSalvaging(
    JSON.parse(JSON.stringify(saveWorkspaceLayout(loadedOnlyB)))
  )
  if (!parsedOnlyB.ok) {
    throw new Error(parsedOnlyB.error)
  }
  const restoredOnlyB = buildHydratedEditorSessionState(
    parsedOnlyB.value,
    new Set([twinWorktree]),
    twinWorktree
  ).state
  expect(restoredOnlyB.openFiles).toHaveLength(1)
  expect(restoredOnlyB.openFiles[0]?.id).toBe(sshBId)
  expect(restoredOnlyB.openFiles[0]?.executionHostId).toBe('ssh:ssh-b')
  expect(restoredOnlyB.editorDrafts[sshBId]).toBe('draft on ssh-b')
})

it('retains both SSH-A and SSH-B same-path drafts and folds same-owner drafts during partition adoption', () => {
  const baseSession = {
    ...getDefaultWorkspaceSession(),
    openFilesByWorktree: {
      [WORKTREE]: [
        record({ executionHostId: 'ssh:ssh-a', dirtyDraftContent: 'draft on ssh-a' }),
        record({ executionHostId: 'ssh:ssh-b', dirtyDraftContent: 'draft on ssh-b' })
      ]
    }
  }
  const hostSession = {
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: {
      [WORKTREE]: [
        {
          id: 'term-1',
          ptyId: null,
          worktreeId: WORKTREE,
          title: 'Terminal',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 1
        }
      ]
    },
    openFilesByWorktree: {
      [WORKTREE]: [record({ executionHostId: 'ssh:ssh-a' })]
    }
  }

  const adopted = adoptStrandedHostPartitionSession(baseSession, hostSession, {
    ownedSessionKeys: new Set([WORKTREE])
  })
  expect(
    adopted.session.openFilesByWorktree?.[WORKTREE]?.map((file) => ({
      host: file.executionHostId,
      draft: file.dirtyDraftContent
    }))
  ).toEqual([
    { host: 'ssh:ssh-a', draft: 'draft on ssh-a' },
    { host: 'ssh:ssh-b', draft: 'draft on ssh-b' }
  ])

  // Same-owner divergent drafts in base fold cleanly without dropping either text.
  const nextSameOwner = {
    ...getDefaultWorkspaceSession(),
    openFilesByWorktree: {
      [WORKTREE]: [record({ executionHostId: 'ssh:ssh-a' })]
    }
  }
  const baseSameOwner = {
    ...getDefaultWorkspaceSession(),
    openFilesByWorktree: {
      [WORKTREE]: [
        record({ executionHostId: 'ssh:ssh-a', dirtyDraftContent: 'first edit' }),
        record({ executionHostId: 'ssh:ssh-a', dirtyDraftContent: 'second edit' })
      ]
    }
  }
  keepUnsavedDrafts(nextSameOwner, baseSameOwner)
  const kept = nextSameOwner.openFilesByWorktree?.[WORKTREE]
  expect(kept).toHaveLength(1)
  expect(kept?.[0]?.dirtyDraftContent).toBe('first edit')
  expect(kept?.[0]?.strandedDrafts?.map((draft) => draft.dirtyDraftContent)).toEqual([
    'second edit'
  ])
})
