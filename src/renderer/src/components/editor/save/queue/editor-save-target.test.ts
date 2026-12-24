import { expect, it } from 'vitest'
import { buildHydratedEditorSessionState } from '@/store/slices/editor/hydration/hydrated-editor-session-state'
import { resolveEditorFileIdForOwner } from '@/store/slices/editor/file-ids/editor-file-ids'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { getDefaultWorkspaceSession } from '../../../../../../shared/orca-profiles/constants'
import { getEditorSaveTargetFile } from './editor-save-target'

const LOCAL = 'local-repo::/home/me/app'
const SSH = 'ssh-repo::/home/me/app'
const PATH = '/home/me/app/README.md'
const PREVIEW_ID = `markdown-preview::${PATH}`

const file = (worktreeId: string, patch: Partial<OpenFile>): OpenFile => ({
  id: PATH,
  filePath: PATH,
  relativePath: 'README.md',
  worktreeId,
  language: 'markdown',
  isDirty: false,
  mode: 'edit',
  ...patch
})

function restoredWithoutItsSource(): OpenFile[] {
  const tab = (worktreeId: string, entityId: string) => ({
    id: entityId,
    entityId,
    groupId: 'g',
    worktreeId,
    contentType: 'editor' as const,
    label: 'README.md (preview)',
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 1
  })
  const session = {
    ...getDefaultWorkspaceSession(),
    unifiedTabs: { [LOCAL]: [tab(LOCAL, PREVIEW_ID)], [SSH]: [tab(SSH, PATH)] },
    openFilesByWorktree: {
      [SSH]: [{ filePath: PATH, relativePath: 'README.md', worktreeId: SSH, language: 'markdown' }]
    }
  }
  return buildHydratedEditorSessionState(session, new Set([LOCAL, SSH]), LOCAL).state.openFiles
}

it('never saves a preview into another host’s file at the same path', () => {
  const live = [
    file(LOCAL, { id: PREVIEW_ID, mode: 'markdown-preview', markdownPreviewSourceFileId: PATH }),
    // An SSH workspace that reconnects brings its file in after the preview.
    file(SSH, {})
  ]
  for (const openFiles of [restoredWithoutItsSource(), live]) {
    const preview = openFiles.find((open) => open.id === PREVIEW_ID)!
    expect(getEditorSaveTargetFile(preview, openFiles)).toBeNull()
    const id = resolveEditorFileIdForOwner({ openFiles }, PATH, LOCAL, undefined, ['edit'])
    const source = file(LOCAL, { id })
    expect(getEditorSaveTargetFile(preview, [...openFiles, source])).toBe(source)
  }
  // A paired server's preview, beside this computer's file in the same workspace.
  const served = { ...live[0]!, runtimeEnvironmentId: 'server-1' }
  const mine = file(LOCAL, { runtimeEnvironmentId: null })
  expect(getEditorSaveTargetFile(served, [served, mine])).toBeNull()
})
