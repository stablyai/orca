import type { PreloadApi } from '../../../../../preload/api-types'

export type UIUpdates = Parameters<PreloadApi['ui']['set']>[0]

/** Only panel widths that differ from the write baseline: a paired web client has no live UI updates,
 *  so sending its whole cached record would revert panels another client resized meanwhile. */
export function changedRightSidebarPanelWidths(
  widths: NonNullable<UIUpdates['rightSidebarWidthByPanel']>,
  baseline: Readonly<Record<string, number>> | undefined
): UIUpdates['rightSidebarWidthByPanel'] | undefined {
  const changed: Record<string, number> = {}
  for (const [panel, width] of Object.entries(widths)) {
    if (baseline?.[panel] !== width) {
      changed[panel] = width
    }
  }
  return Object.keys(changed).length > 0 ? changed : undefined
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
