export const SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT =
  'orca-scroll-to-current-workspace-reveal-request'

export type ScrollToCurrentWorkspaceRevealRequestDetail =
  | {
      target?: { type: 'active-workspace'; keyboardBotEntryKey?: string }
      beginRename?: boolean
      /** False: scroll to the row without its glow, as an activation's reveal does. */
      highlight?: boolean
      keepFolds?: boolean
    }
  | {
      target: { type: 'sidebar-row'; rowKey: string }
      highlight?: boolean
      keepFolds?: undefined
    }

function dispatchScrollToCurrentWorkspaceReveal(
  detail?: ScrollToCurrentWorkspaceRevealRequestDetail
): void {
  if (typeof window === 'undefined') {
    return
  }
  window.dispatchEvent(
    new CustomEvent(SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT, { detail })
  )
}

export function requestScrollToCurrentWorkspaceReveal(options?: {
  highlight?: boolean
  keyboardBotEntryKey?: string
  keepFolds?: boolean
}): void {
  dispatchScrollToCurrentWorkspaceReveal(
    options?.highlight === false
      ? {
          target: { type: 'active-workspace', keyboardBotEntryKey: options.keyboardBotEntryKey },
          highlight: false,
          keepFolds: options.keepFolds
        }
      : undefined
  )
}

export function requestScrollToCurrentWorkspaceRevealAndRename(): void {
  dispatchScrollToCurrentWorkspaceReveal({
    target: { type: 'active-workspace' },
    beginRename: true
  })
}
