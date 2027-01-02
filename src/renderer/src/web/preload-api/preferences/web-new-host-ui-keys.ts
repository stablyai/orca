import type { PreloadApi } from '../../../../../preload/api-types'

export type UIUpdates = Parameters<PreloadApi['ui']['set']>[0]

/** Only panel widths that differ from the write baseline: a paired web client has no live UI updates,
 *  so sending its whole cached record would revert panels another client resized meanwhile. */
export function changedRightSidebarPanelWidths(
  widths: Readonly<Record<string, number>>,
  baseline: Readonly<Record<string, number>> | undefined
): Record<string, number> | undefined {
  const changed: Record<string, number> = {}
  for (const [panel, width] of Object.entries(widths)) {
    if (baseline?.[panel] !== width) {
      changed[panel] = width
    }
  }
  return Object.keys(changed).length > 0 ? changed : undefined
}

/** Reduces wire updates to the panel widths this write changed against its baseline. Other keys pass
 *  through as they are; without a changed panel width the key is dropped, so another client's newer
 *  widths for panels this write did not touch stay in place. */
export function panelWidthsChangedSinceBaseline<
  T extends { rightSidebarWidthByPanel?: Readonly<Record<string, number>> }
>(updates: T, baseline: Readonly<Record<string, number>> | undefined): T {
  const widths = updates.rightSidebarWidthByPanel
  if (baseline === undefined || widths === undefined) {
    return updates
  }
  const changed = changedRightSidebarPanelWidths(widths, baseline)
  if (changed === undefined) {
    const { rightSidebarWidthByPanel: _dropped, ...rest } = updates
    return rest as T
  }
  return { ...updates, rightSidebarWidthByPanel: changed } as T
}

/** Desktop windows keep the complete map: secondary-window chrome storage replaces the map instead of
 *  merging entries. Only paired web clients reduce it to baseline changes, because their host merges. */
export function panelWidthsForWrite<
  T extends { rightSidebarWidthByPanel?: Readonly<Record<string, number>> }
>(updates: T, baseline: Readonly<Record<string, number>> | undefined, pairedWebClient: boolean): T {
  return pairedWebClient ? panelWidthsChangedSinceBaseline(updates, baseline) : updates
}

/** Sends each newest key in its own write: an older host rejects a whole write that has a key it does not know. */
export function sendNewHostUiKeysApart(
  updates: UIUpdates,
  send: (updates: UIUpdates) => Promise<unknown>
): Promise<unknown> {
  const {
    sidebarBotsHeightIsExact,
    sidebarThreadsSizedWithoutProjects,
    rightSidebarWidthByPanel,
    ...known
  } = updates
  const writes: UIUpdates[] = Object.keys(known).length === 0 ? [] : [known]
  if (sidebarBotsHeightIsExact !== undefined) {
    writes.push({ sidebarBotsHeightIsExact })
  }
  if (sidebarThreadsSizedWithoutProjects !== undefined) {
    writes.push({ sidebarThreadsSizedWithoutProjects })
  }
  if (rightSidebarWidthByPanel !== undefined) {
    writes.push({ rightSidebarWidthByPanel })
  }
  // All start now, so later writes cannot overtake them.
  return writes.length === 0 ? send(updates) : Promise.all(writes.map((write) => send(write)))
}
