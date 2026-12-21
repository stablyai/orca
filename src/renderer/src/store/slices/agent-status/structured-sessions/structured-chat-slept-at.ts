import type { StateCreator } from 'zustand'
import { isStructuredTab } from '../../../../../../shared/agent-session/view/structured-agent-session-tab'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { AppState } from '../../../types'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'

/** Host Sleep answers and the unidentified-owner awake fallback, by chat pane key.
 *  Written only by the status bridge, dropped with its projection, never saved. */
export type StructuredChatSleptAtByPaneKey = Readonly<Record<string, number | null>>

export type StructuredChatSleptAtSlice = {
  structuredChatSleptAtByPaneKey: StructuredChatSleptAtByPaneKey
}

const EMPTY_SLEPT_CHATS: StructuredChatSleptAtByPaneKey = Object.freeze({})

function createStructuredChatPresenceSelector(
  matches: (sleptAt: number | null | undefined) => boolean
) {
  const byTabs = new WeakMap<readonly Tab[], WeakMap<StructuredChatSleptAtByPaneKey, boolean>>()
  return (
    tabs: readonly Tab[] | undefined,
    sleptAtByPaneKey: StructuredChatSleptAtByPaneKey = EMPTY_SLEPT_CHATS
  ): boolean => {
    if (!tabs?.length) {
      return false
    }
    let bySleptAt = byTabs.get(tabs)
    const cached = bySleptAt?.get(sleptAtByPaneKey)
    if (cached !== undefined) {
      return cached
    }
    const result = tabs.some(
      (tab) => isStructuredTab(tab) && matches(sleptAtByPaneKey[chatPaneKey(tab.entityId)])
    )
    // Store selectors run on every write; immutable snapshots reuse scans without retaining closed tabs.
    bySleptAt ??= new WeakMap()
    bySleptAt.set(sleptAtByPaneKey, result)
    byTabs.set(tabs, bySleptAt)
    return result
  }
}

/** Missing is unknown; null keeps the chat awake for display, without proving execution. */
export const hasUnknownStructuredChat = createStructuredChatPresenceSelector(
  (sleptAt) => sleptAt === undefined
)

/** Any chat not explicitly slept, unknown included, so the dot agrees with the sleeping-workspace check. */
export const hasAwakeStructuredChat = createStructuredChatPresenceSelector(
  (sleptAt) => typeof sleptAt !== 'number'
)

export type StructuredChatSleptAtWrite = {
  paneKey: string
  sleptAt: number | null | undefined
}

export function applyStructuredChatSleptAtWrites(
  current: StructuredChatSleptAtByPaneKey,
  writes: readonly StructuredChatSleptAtWrite[]
): StructuredChatSleptAtByPaneKey {
  let draft: Record<string, number | null> | null = null
  for (const write of writes) {
    const target = draft ?? current
    if (target[write.paneKey] === write.sleptAt) {
      continue
    }
    if (!draft) {
      draft = { ...current }
    }
    if (write.sleptAt === undefined) {
      delete draft[write.paneKey]
    } else {
      draft[write.paneKey] = write.sleptAt
    }
  }
  return draft ?? current
}

export const createStructuredChatSleptAtSlice: StateCreator<
  AppState,
  [],
  [],
  StructuredChatSleptAtSlice
> = () => ({
  structuredChatSleptAtByPaneKey: {}
})
