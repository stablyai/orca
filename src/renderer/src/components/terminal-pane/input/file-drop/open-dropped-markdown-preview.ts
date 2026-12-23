import type { AppState } from '@/store/types'
import type { MarkdownDropReadScope } from '../../../../../../shared/document-preview/doc-preview-file-access'

type PreviewFile = Parameters<AppState['openMarkdownPreview']>[0]

export async function openDroppedMarkdownPreview(
  getState: () => AppState,
  file: PreviewFile,
  placementWorkspaceId: string,
  markdownDropReadScope?: MarkdownDropReadScope
): Promise<boolean> {
  const state = getState()
  return new Promise<boolean>((resolve) => {
    const settle = (consumed: boolean) => {
      resolve(consumed)
    }
    try {
      const accepted = state.openMarkdownPreview(file, {
        placementWorkspaceId,
        markdownDropReadScope,
        onPlacementDecision: (decision) => settle(decision !== 'refused')
      })
      if (!accepted) {
        settle(false)
      }
    } catch {
      // A throw after dispatch may still have committed. Never paste a second time.
      settle(true)
    }
  })
}
