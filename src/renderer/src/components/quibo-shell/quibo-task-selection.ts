import type { NormalizedTaskItem } from '../task-page/split-list/types'

export type QuiboTaskSelection = {
  id: string | null
  /** Chosen by the user rather than defaulted to the first item. */
  picked: boolean
}

export const NO_TASK_SELECTION: QuiboTaskSelection = { id: null, picked: false }

/** Returns the same object when nothing changes, so it is safe to store during render. */
export function resolveTaskSelection(
  items: readonly Pick<NormalizedTaskItem, 'id'>[],
  selection: QuiboTaskSelection,
  preferNotion: boolean
): QuiboTaskSelection {
  const { id, picked } = selection
  if (id !== null && items.some((item) => item.id === id)) {
    // Why: engine tickets can load first; a default taken from them gives way to Notion, a pick does not.
    if (picked || !preferNotion || !id.startsWith('engine:')) {
      return selection
    }
  }
  const nextId = items[0]?.id ?? null
  return nextId === id ? selection : { id: nextId, picked: false }
}
