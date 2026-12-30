import type { AppState } from '@/store/types'
import type { OpenFilePathRekey } from '@/store/slices/editor/types/open-file-path-rekey'

type NotebookRename = (state: AppState, rekeys: readonly OpenFilePathRekey[]) => void

let rename: NotebookRename | undefined

export function registerNotebookKernelRename(handler: NotebookRename): void {
  rename = handler
}

export function handOffRenamedNotebookKernels(
  state: AppState,
  rekeys: readonly OpenFilePathRekey[]
): void {
  // The kernel code loads with the notebook viewer.
  rename?.(state, rekeys)
}
