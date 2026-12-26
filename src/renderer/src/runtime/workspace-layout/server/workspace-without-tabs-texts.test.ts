import { afterEach, expect, it, onTestFinished } from 'vitest'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { workspaceIdentityOf } from '../../../../../shared/window-ownership/window-claims'
import { trackAwaitedServerFrames } from './awaited-server-frames'
import { strandTextsOfWorkspacesWithoutTabs } from './workspace-without-tabs-texts'

const movedFile = (id: string, worktreeId: string): OpenFile => ({
  id,
  worktreeId,
  filePath: `/srv/${id}`,
  relativePath: id,
  language: 'plaintext',
  mode: 'edit',
  isDirty: true,
  runtimeEnvironmentId: 'server',
  fromProjectMove: true
})

afterEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: false })
})

it('leaves a text to the window that shows its workspace, so it is not recovered twice', () => {
  const frames = trackAwaitedServerFrames(
    'server',
    () => false,
    () => false
  )
  onTestFinished(frames.close)
  frames.noteDrawn([])
  const elsewhere = workspaceIdentityOf('runtime:server', 'there::/elsewhere')
  setWindowOwnershipSnapshot(
    { claims: [], ownerByWorkspace: { [elsewhere]: 'win-2' } },
    { hydrated: true }
  )
  useAppStore.setState({
    openFiles: [movedFile('mine.txt', 'there::/srv'), movedFile('theirs.txt', 'there::/elsewhere')],
    editorDrafts: { 'mine.txt': 'typed here', 'theirs.txt': 'shown there' }
  })

  strandTextsOfWorkspacesWithoutTabs()

  const { openFiles, strandedEditorDrafts } = useAppStore.getState()
  expect(openFiles.map(({ id }) => id)).toEqual(['theirs.txt'])
  expect(Object.keys(strandedEditorDrafts)).toEqual(['there::/srv'])
})
