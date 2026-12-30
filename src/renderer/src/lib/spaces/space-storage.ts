import { useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { createListenerSet } from '#shared/collections/listener-set'
import {
  DEFAULT_SPACE_ID,
  EMPTY_SPACE_LAYOUT,
  readSpaceLayout,
  type Space,
  type SpaceLayout
} from './space-layout'

const LAYOUT_KEY = 'orca.sidebarSpaces.v1'
const ACTIVE_KEY = 'orca.sidebarSpaces.active.v1'

export type Spaces = { layout: SpaceLayout; active: Space }

/** Browser tabs share one storage, so the saved id only says where a window starts. */
let activeId: string | undefined
let cached: { raw: string | null; activeId: string; spaces: Spaces } | undefined

function readSaved(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function readLayout(raw: string | null): SpaceLayout {
  try {
    return readSpaceLayout(raw)
  } catch {
    return EMPTY_SPACE_LAYOUT
  }
}

export function readSpaces(): Spaces {
  const raw = readSaved(LAYOUT_KEY)
  activeId ??= readSaved(ACTIVE_KEY) ?? DEFAULT_SPACE_ID
  if (cached?.raw !== raw || cached.activeId !== activeId) {
    const layout = readLayout(raw)
    const active = layout.spaces.find((space) => space.id === activeId) ?? layout.spaces[0]
    cached = { raw, activeId, spaces: { layout, active } }
  }
  return cached.spaces
}

const { subscribe, notify } = createListenerSet()
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (!event.key || event.key === LAYOUT_KEY) {
      notify()
    }
  })
}

export const useSpaces = (): Spaces => useSyncExternalStore(subscribe, readSpaces)

export function saveSpaces(edit: (layout: SpaceLayout) => SpaceLayout): boolean {
  try {
    const raw = localStorage.getItem(LAYOUT_KEY)
    let before = EMPTY_SPACE_LAYOUT
    try {
      before = readSpaceLayout(raw)
    } catch {
      // Kept for a manual repair; without this no later change could be saved.
      localStorage.setItem(`${LAYOUT_KEY}.invalid`, raw ?? '')
    }
    localStorage.setItem(LAYOUT_KEY, JSON.stringify(edit(before)))
    notify()
    return true
  } catch {
    toast.error(translate('sidebar.spaces.saveFailed', 'Could not save Spaces on this device.'))
    return false
  }
}

export function setActiveSpaceId(id: string): void {
  activeId = id
  try {
    localStorage.setItem(ACTIVE_KEY, id)
  } catch {
    // Losing it only means the next start opens another Space.
  }
  notify()
}
