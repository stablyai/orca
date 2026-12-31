import { useEffect, useRef } from 'react'
import { useWorkspaceRuntimeEnvironmentId } from '@/lib/workspace/ownership/workspace-runtime-environment'
import { REFUSED_WSL_READ_REPOLL_MS } from '@/runtime/hosts/wsl/wsl-refused-read-watch'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { wslNotRunningRefusalDistro } from '#shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import type {
  DiffContent,
  EditorPanelFileContentLoader,
  FileContent
} from './editor-panel-content-types'
import type { EditorPanelDiffContentLoader } from './useEditorPanelDiffContentLoader'

/** A paired host's running signal can't reach this window: ask again, without waking, while shown. */
export function useRefusedReadRepoll({
  shownFile,
  isVisible,
  fileContents,
  diffContents,
  loadFileContent,
  loadDiffContent
}: {
  shownFile: OpenFile | null
  isVisible: boolean
  fileContents: Record<string, FileContent>
  diffContents: Record<string, DiffContent>
  loadFileContent: EditorPanelFileContentLoader
  loadDiffContent: EditorPanelDiffContentLoader
}): void {
  const environmentId = useWorkspaceRuntimeEnvironmentId(shownFile?.worktreeId)
  const fileId = shownFile?.id ?? ''
  const fileRefused = wslNotRunningRefusalDistro(fileContents[fileId]?.loadError) !== null
  const diffRefused = diffContents[fileId]?.refusedByStoppedDistro !== undefined
  const readAgainRef = useRef(() => {})
  useEffect(() => {
    readAgainRef.current = () => {
      if (!shownFile) {
        return
      }
      if (fileRefused) {
        const { filePath, id, worktreeId, relativePath } = shownFile
        void loadFileContent(filePath, id, worktreeId, relativePath)
      }
      if (diffRefused) {
        void loadDiffContent(shownFile)
      }
    }
  })
  const waits = isVisible && environmentId !== null && (fileRefused || diffRefused)
  useEffect(() => {
    if (!waits) {
      return
    }
    // The helper runs at once; this read was refused just now.
    let justRefused = true
    return installWindowVisibilityInterval({
      run: () => {
        if (!justRefused) {
          readAgainRef.current()
        }
        justRefused = false
      },
      intervalMs: REFUSED_WSL_READ_REPOLL_MS,
      slowWhileUnfocused: true
    })
  }, [waits])
}
