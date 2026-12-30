import { expect, it } from 'vitest'
import { buildEditorSessionData } from '@/lib/workspace/persistence/workspace-session'
import { withoutRecoveredStrandedDrafts } from '@/lib/workspace/persistence/stranded-editor-drafts'
import { getDefaultWorkspaceSession } from '../../../../../../shared/orca-profiles/constants'
import { loadWorkspaceLayout } from '../../../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { nameBasedLoadContext } from '../../../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import { saveWorkspaceLayout } from '../../../../../../shared/workspace-layout/persistence/workspace-layout-save'
import { parseWorkspaceSessionSalvaging } from '../../../../../../shared/workspace-session/workspace-session-salvage'
import type { PersistedOpenFile } from '../../../../../../shared/workspace-session/workspace-session-state-types'
import { buildOwnedEditorFileId } from '../file-ids/editor-file-ids'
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
