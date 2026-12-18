import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { toast } from 'sonner'
import { openBotGroup } from '@/lib/bot-group-catalog'
import { routeWorkspaceSelectionToOwner } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  BOTS_GROUP_KEY,
  getLineageGroupKey
} from '../../../../shared/sidebar-list/sections/group-keys'
import {
  isEntryVisibleInBotSidebarTab,
  selectBotSidebarTab
} from '../../../../shared/bots/bot-sidebar-tabs'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { openBotFromSidebar } from './BotRow'
import type { BotSearchEntry } from './BotSearchResultRow'
import { pruneBotAutoUnfoldMemory } from './bot-auto-unfold-memory'
import { pruneBotPurposes } from './bot-purpose-cache'
import { botErrorMessage } from './bot-presentation'
import { pruneBotSidebarChildren } from './bot-sidebar-child-presence'
import { pruneBotSidebarPaging } from './bot-sidebar-paging'
import { pruneBotSidebarOlderChats } from './use-bot-sidebar-older-chats'
import { revealBotSidebarRow } from './reveal-bot-sidebar-row'

type RowFocusRequest = {
  entryId: string
  refFor: (id: string) => React.RefCallback<HTMLDivElement> | undefined
}

export type BotSidebarSearchState = {
  focusRequest: RowFocusRequest | null
  open: boolean
  showingResults: boolean
  setHasQuery: (hasQuery: boolean) => void
  toggleOpen: () => void
  buttonRef: React.RefObject<HTMLButtonElement | null>
  /** The search field, its results and the list: focus here leaves with the search. */
  regionRef: React.RefObject<HTMLDivElement | null>
  /** Esc: close and put focus back on the toggle. */
  cancel: () => void
  /** Opens a result; it closes the search and shows the entry's row unless something newer came first. */
  select: (entry: BotSearchEntry) => void
  /** The query changed, or focus left the search: a result still opening no longer touches the search. */
  supersede: () => void
  /** The section fold clicked while searching ends the search; true when that was all it did. */
  endForFold: () => boolean
  /** "Reveal current" wins over a query whose results hide the list it reveals in: that search ends. */
  endForReveal: () => void
}

function focusIsNowhere(): boolean {
  const focused = document.activeElement
  return !focused || focused === document.body || !focused.isConnected
}

/**
 * The Bots section's search session. One generation fences everything a selection does after it
 * starts (a group's open, its error, closing, unfolding, the row focus): any newer action ends it.
 */
export function useBotSidebarSearch({
  listRef,
  savedEntries,
  onOpenBot,
  enabled = true,
  tabFilteringEnabled = true
}: {
  listRef: React.RefObject<HTMLDivElement | null>
  savedEntries: readonly (
    | { kind: 'bot'; home: { id: string }; id: string }
    | { kind: 'group'; id: string }
  )[]
  onOpenBot: () => void
  enabled?: boolean
  tabFilteringEnabled?: boolean
}): BotSidebarSearchState {
  const [open, setOpen] = useState(false)
  const [hasQuery, setHasQuery] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const regionRef = useRef<HTMLDivElement>(null)
  const generation = useRef(0)
  const [focusRequest, setFocusRequest] = useState<RowFocusRequest | null>(null)
  const savedCollapsed = useAppStoreKey('collapsedGroups', (collapsedGroups) =>
    collapsedGroups.has(BOTS_GROUP_KEY)
  )

  const invalidate = useCallback((): number => {
    generation.current += 1
    return generation.current
  }, [])
  const endSession = useCallback((): number => {
    setFocusRequest(null)
    return invalidate()
  }, [invalidate])
  useEffect(() => () => void invalidate(), [invalidate])

  // A clicked header can blur back to body before the lazy result mounts.
  useLayoutEffect(() => {
    if (!open && !focusRequest) {
      return
    }
    const cancelOutside = ({ target }: Event): void => {
      if (target instanceof Node && !regionRef.current?.contains(target)) {
        endSession()
      }
    }
    document.addEventListener('pointerdown', cancelOutside, true)
    document.addEventListener('focusin', cancelOutside, true)
    return () => {
      document.removeEventListener('pointerdown', cancelOutside, true)
      document.removeEventListener('focusin', cancelOutside, true)
    }
  }, [open, focusRequest, endSession])

  const hasEntries = savedEntries.length > 0
  const hasBots = useMemo(() => savedEntries.some((entry) => entry.kind === 'bot'), [savedEntries])
  const [hadEntries, setHadEntries] = useState(hasEntries)
  const [hadBots, setHadBots] = useState(hasBots)
  if (hadEntries !== hasEntries || hadBots !== hasBots) {
    setHadEntries(hasEntries)
    setHadBots(hasBots)
    if (!hasEntries || (hadBots && !hasBots)) {
      setOpen(false)
    }
  }
  if (!enabled && open) {
    setOpen(false)
  }
  if (
    focusRequest &&
    (!enabled || !savedEntries.some((entry) => entry.id === focusRequest.entryId))
  ) {
    setFocusRequest(null)
  }
  // In the same commit, so no result still opening can act once the search has gone.
  useLayoutEffect(() => {
    if (!enabled || !hasEntries || !hasBots) {
      invalidate()
    }
  }, [enabled, hasEntries, hasBots, invalidate])

  const complete = useCallback(
    (entryId: string): void => {
      const session = generation.current
      // Closing takes the field and results away; move focus to the row only if it would go with them.
      const focused = document.activeElement
      const moveFocus = focusIsNowhere() || !!regionRef.current?.contains(focused)
      flushSync(() => {
        const { collapsedGroups, botSidebarTabs } = useAppStore.getState()
        if (collapsedGroups.has(BOTS_GROUP_KEY)) {
          appStoreActions.toggleCollapsedGroup(BOTS_GROUP_KEY)
        }
        if (tabFilteringEnabled && !isEntryVisibleInBotSidebarTab(botSidebarTabs, entryId)) {
          appStoreActions.setBotSidebarTabs((current) => selectBotSidebarTab(current, null))
        }
        setOpen(false)
        if (moveFocus) {
          // Pin the result through Suspense and reveal only once the real row is in the list.
          const onMount = (row: HTMLDivElement | null): void => {
            if (!row || session !== generation.current) {
              return
            }
            setFocusRequest(null)
            revealBotSidebarRow({
              sidebarKey: entryId,
              isCurrent: () =>
                session === generation.current &&
                (focusIsNowhere() || document.activeElement === focused),
              focusName: true,
              defer: false,
              getList: () => listRef.current
            })
          }
          setFocusRequest({ entryId, refFor: (id) => (id === entryId ? onMount : undefined) })
        }
      })
    },
    [listRef, tabFilteringEnabled]
  )

  const select = useCallback(
    (entry: BotSearchEntry): void => {
      const session = endSession()
      if (entry.kind === 'bot') {
        if (
          routeWorkspaceSelectionToOwner(
            folderWorkspaceKey(entry.bot.folderWorkspaceId),
            entry.bot.hostId
          )
        ) {
          complete(entry.id)
          return
        }
        openBotFromSidebar(entry.bot, () => {
          if (session === generation.current) {
            onOpenBot()
            complete(entry.id)
          }
        })
        return
      }
      if (
        routeWorkspaceSelectionToOwner(
          folderWorkspaceKey(entry.group.folderWorkspaceId),
          entry.group.hostId
        )
      ) {
        complete(entry.id)
        return
      }
      void openBotGroup(entry.group).then(
        () => {
          if (session === generation.current) {
            onOpenBot()
            complete(entry.id)
          }
        },
        (error: unknown) => {
          if (session === generation.current) {
            toast.error(botErrorMessage(error))
          }
        }
      )
    },
    [complete, endSession, onOpenBot]
  )

  const cancel = useCallback((): void => {
    endSession()
    setOpen(false)
    buttonRef.current?.focus()
  }, [endSession])

  const endForFold = (): boolean => {
    endSession()
    if (!open) {
      return false
    }
    setOpen(false)
    // Search opens only from the unfolded header; a fold another writer saved mid-search just stays.
    return savedCollapsed
  }

  // No focus move: the reveal's own button keeps it, and the list it reveals in is where the eye goes.
  const endForReveal = useCallback((): void => {
    endSession()
    if (listRef.current?.closest('[data-bot-sidebar-list-under-results]')) {
      setOpen(false)
    }
  }, [endSession, listRef])

  // Forget what removed bots last saw, so the auto-unfold memory and purpose cache don't grow.
  useEffect(() => {
    const liveKeys = new Set(savedEntries.map((entry) => entry.id))
    pruneBotSidebarChildren(liveKeys)
    pruneBotSidebarPaging(liveKeys)
    pruneBotSidebarOlderChats(liveKeys)
    pruneBotPurposes(liveKeys)
    pruneBotAutoUnfoldMemory(
      new Set(
        savedEntries.flatMap((entry) =>
          entry.kind === 'bot' ? [getLineageGroupKey(folderWorkspaceKey(entry.home.id))] : []
        )
      )
    )
  }, [savedEntries])

  return {
    focusRequest,
    open,
    showingResults: open && hasQuery,
    setHasQuery,
    toggleOpen: () => {
      endSession()
      setOpen((value) => !value)
    },
    buttonRef,
    regionRef,
    cancel,
    select,
    supersede: endSession,
    endForFold,
    endForReveal
  }
}
