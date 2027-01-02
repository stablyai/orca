// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  getOpenFilesForExternalFileChange,
  ORCA_EDITOR_EXTERNAL_FILE_CHANGE_EVENT,
  type EditorPathMutationTarget
} from '@/lib/editor/autosave/editor-autosave'
import { readEditorRuntimeFileContent } from '@/runtime/files/reads/runtime-file-read-client'
import { useAppStore } from '@/store'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { recordSelfWrite } from '@/lib/editor/external-changes/editor-self-write-registry'
import { buildEditorExternalWatchEventHandler } from './editor-external-watch-event-reconciliation'

vi.mock('@/runtime/files/reads/runtime-file-read-client', () => ({
  readEditorRuntimeFileContent: vi.fn()
}))
vi.mock('@/runtime/hosts/platform/worktree-host-folds-unicode-spellings', () => ({
  lazyWorktreeHostIgnoresLetterCase: () => () => true
}))

const initial = useAppStore.getState()
const tab = { worktreeId: 'wt', language: 'typescript', isDirty: false }
const edit: OpenFile = {
  ...tab,
  id: 'edit',
  mode: 'edit',
  relativePath: 'Components/Card.tsx',
  filePath: '/repo/Components/Card.tsx'
}
const diff: OpenFile = {
  ...tab,
  id: 'diff',
  mode: 'diff',
  diffSource: 'unstaged',
  relativePath: 'components/Card.tsx',
  filePath: '/repo/components/Card.tsx'
}

let reloads: string[][]
const recordReload = (event: Event): void => {
  if (!(event instanceof CustomEvent)) {
    return
  }
  const detail: EditorPathMutationTarget = event.detail
  const files = getOpenFilesForExternalFileChange(useAppStore.getState().openFiles, detail)
  reloads.push(files.map((file) => file.id))
}

beforeEach(() => {
  vi.useFakeTimers()
  reloads = []
  window.addEventListener(ORCA_EDITOR_EXTERNAL_FILE_CHANGE_EVENT, recordReload)
})

afterEach(() => {
  window.removeEventListener(ORCA_EDITOR_EXTERNAL_FILE_CHANGE_EVENT, recordReload)
  vi.useRealTimers()
  useAppStore.setState(initial, true)
})

async function reloadedTabs(
  openFiles: OpenFile[],
  saved: OpenFile,
  diskContents: string[]
): Promise<string[]> {
  reloads = []
  vi.mocked(readEditorRuntimeFileContent).mockClear()
  useAppStore.setState({ openFiles })
  recordSelfWrite(saved.filePath, 'saved')
  const { handleFsChanged, dispose } = buildEditorExternalWatchEventHandler(() => ({
    worktreeId: 'wt',
    worktreePath: '/repo',
    connectionId: undefined,
    runtimeEnvironmentId: null
  }))
  for (const content of diskContents) {
    vi.mocked(readEditorRuntimeFileContent).mockResolvedValue({ content, isBinary: false })
    handleFsChanged({
      worktreePath: '/repo',
      events: [{ kind: 'update', absolutePath: edit.filePath }]
    })
    await vi.advanceTimersByTimeAsync(20)
  }
  await vi.advanceTimersByTimeAsync(1000)
  dispose()
  return reloads.flat().sort()
}

it('skips a save echo only for tabs on the saving spelling, in any tab order', async () => {
  for (const openFiles of [
    [edit, diff],
    [diff, edit]
  ]) {
    expect(await reloadedTabs(openFiles, diff, ['saved'])).toEqual(['edit'])
    expect(await reloadedTabs(openFiles, edit, ['saved'])).toEqual(['diff'])
    // An agent write within the reload debounce still reaches the tab that saved.
    expect(await reloadedTabs(openFiles, diff, ['saved', 'agent'])).toEqual(['diff', 'edit'])
  }
})
