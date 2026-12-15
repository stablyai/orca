import type { BrowserSplitFocusEligibility } from '../../../../../shared/browser/guest-lifecycle/browser-page-command-target'

const splitFocusEligibilityByRendererId = new Map<
  number,
  Map<string, BrowserSplitFocusEligibility>
>()
const watchedRendererIds = new Set<number>()

export function updateBrowserSplitFocusEligibility(
  renderer: Electron.WebContents,
  eligibilityByWorkspaceId: unknown
): void {
  if (
    !eligibilityByWorkspaceId ||
    typeof eligibilityByWorkspaceId !== 'object' ||
    Array.isArray(eligibilityByWorkspaceId)
  ) {
    return
  }
  const rendererWebContentsId = renderer.id
  if (!watchedRendererIds.has(rendererWebContentsId)) {
    watchedRendererIds.add(rendererWebContentsId)
    renderer.once?.('destroyed', () => {
      watchedRendererIds.delete(rendererWebContentsId)
      splitFocusEligibilityByRendererId.delete(rendererWebContentsId)
    })
  }
  const next = new Map<string, BrowserSplitFocusEligibility>()
  for (const [workspaceId, raw] of Object.entries(eligibilityByWorkspaceId)) {
    if (
      raw &&
      typeof raw === 'object' &&
      'hasHorizontalSplit' in raw &&
      'canFocusLeft' in raw &&
      'canFocusRight' in raw &&
      typeof raw.hasHorizontalSplit === 'boolean' &&
      typeof raw.canFocusLeft === 'boolean' &&
      typeof raw.canFocusRight === 'boolean'
    ) {
      next.set(workspaceId, {
        hasHorizontalSplit: raw.hasHorizontalSplit,
        canFocusLeft: raw.canFocusLeft,
        canFocusRight: raw.canFocusRight
      })
    }
  }
  splitFocusEligibilityByRendererId.set(rendererWebContentsId, next)
}

export function getBrowserSplitFocusEligibility(
  rendererWebContentsId: number | undefined,
  workspaceId: string | null | undefined
): BrowserSplitFocusEligibility | null {
  if (rendererWebContentsId === undefined || !workspaceId) {
    return null
  }
  return splitFocusEligibilityByRendererId.get(rendererWebContentsId)?.get(workspaceId) ?? null
}

export function clearBrowserSplitFocusEligibilityForRenderer(rendererWebContentsId: number): void {
  splitFocusEligibilityByRendererId.delete(rendererWebContentsId)
}

export function clearAllBrowserSplitFocusEligibility(): void {
  splitFocusEligibilityByRendererId.clear()
}
