// "Reveal current" for the Bots section: unfold the path to the row, then scroll it into view
// and flash it once the deepest row it can reach has mounted.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { handPendingRevealToBots } from '@/components/sidebar/worktree-list/navigation/pending-reveal-inputs'
import {
  SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT,
  type ScrollToCurrentWorkspaceRevealRequestDetail
} from '@/lib/workspace/navigation/scroll-to-current-workspace-status'
import { revealElementInScrollContainer } from '@/components/sidebar/worktree-list/navigation/worktree-sidebar-reveal'
import { readSidebarRevealTarget } from '@/components/sidebar/sidebar-reveal-target-state'
import {
  botWorkerLineRowKey,
  sidebarRevealTargetKey
} from '#shared/sidebar-list/sidebar-reveal-target'
import {
  findBotsRevealElement,
  planBotsRevealTarget,
  wantedDepth,
  type BotsRevealEntry
} from './bots-sidebar-reveal-dom'
import { botsFolded } from './reveal-bot-sidebar-row'
import { BOTS_GROUP_KEY } from '#shared/sidebar-list/sections/group-keys'
import { startBotsRevealGlow, type BotsRevealGlow } from './bots-sidebar-reveal-glow'
import type { BotsRevealContextValue, BotsRevealRequest } from './bots-sidebar-reveal-context'
import { seekDistantBotSidebarRow } from './rows/bot-sidebar-virtual-scroll'
import type { BotHomeWorkersEntry } from './ordering/use-bot-sidebar-arrangement'

/** Long enough for a paired server's chat read; past it, the bot row stands as the reveal. */
const BOTS_REVEAL_MAX_WAIT_MS = 10_000

const pageListListeners = new Set<() => void>()
let pageListElement: HTMLElement | null = null

/** The bot page's chat list, when the sidebar is no longer drawing those rows. */
export function setBotMainConversationListElement(element: HTMLElement | null): void {
  if (pageListElement === element) {
    return
  }
  pageListElement = element
  for (const listener of pageListListeners) {
    listener()
  }
}

function getBotMainConversationListElement(): HTMLElement | null {
  return pageListElement
}

function subscribeBotMainConversationList(listener: () => void): () => void {
  pageListListeners.add(listener)
  return () => {
    pageListListeners.delete(listener)
  }
}

const revealListeners = new Set<() => void>()
const emptyReveal: BotsRevealContextValue = { request: null, settle: () => {} }
let publishedReveal: BotsRevealContextValue = emptyReveal

/** The sidebar's live reveal, for the page list that sits outside BotsRevealProvider. */
export function getPublishedBotsReveal(): BotsRevealContextValue {
  return publishedReveal
}

export function subscribePublishedBotsReveal(listener: () => void): () => void {
  revealListeners.add(listener)
  return () => {
    revealListeners.delete(listener)
  }
}

function setPublishedBotsReveal(value: BotsRevealContextValue): void {
  if (publishedReveal === value) {
    return
  }
  publishedReveal = value
  for (const listener of revealListeners) {
    listener()
  }
}

type LiveRequest = {
  request: BotsRevealRequest
  sourceKey: string
  /** Deepest depth revealed so far, 0 for none. */
  revealedDepth: 0 | 1 | 2 | 3
  revealedElement: HTMLElement | null
  /** "Reveal current" glows its row; an activation's reveal only scrolls to it. */
  glow: boolean
  settled: boolean
  sought: boolean
  frames: number[]
  timers: number[]
}

/** The Bots section's side of "Reveal current": listens for the request, unfolds the path, and
 *  reveals the deepest mounted row, holding the bot row as the reveal until its chat read answers.
 *  `listShown`: the section is unfolded and has rows. `entries`: each row's home, for its fold. */
export function useBotsSidebarReveal(
  listRef: React.RefObject<HTMLDivElement | null>,
  listShown: boolean,
  entries: readonly BotsRevealEntry[],
  homeWorkers: readonly BotHomeWorkersEntry[],
  /** Runs as a request starts: a search hiding the list ends, so the revealed row shows. */
  beforeReveal: () => void
): BotsRevealContextValue {
  const [request, setRequest] = useState<BotsRevealRequest | null>(null)
  const live = useRef<LiveRequest | null>(null)
  const glow = useRef<BotsRevealGlow | null>(null)
  const nonceRef = useRef(0)
  const entriesRef = useRef(entries)
  const beforeRevealRef = useRef(beforeReveal)
  useLayoutEffect(() => {
    entriesRef.current = entries
    beforeRevealRef.current = beforeReveal
  })

  const stop = useCallback((entry: LiveRequest | null) => {
    if (!entry) {
      return
    }
    entry.frames.forEach((frame) => window.cancelAnimationFrame(frame))
    entry.timers.forEach((timer) => window.clearTimeout(timer))
    if (live.current === entry) {
      live.current = null
    }
  }, [])

  const finish = useCallback(
    (entry: LiveRequest) => {
      if (live.current !== entry) {
        return
      }
      const { request: finished, revealedDepth } = entry
      stop(entry)
      setRequest((current) => (current?.nonce === finished.nonce ? null : current))
      if (!finished.beginRename) {
        return
      }
      if (finished.target.worker && revealedDepth === 3) {
        const { worker } = finished.target
        useAppStore.getState().setRenamingWorktreeId({
          worktreeId: worker.id,
          rowKey: botWorkerLineRowKey(worker.identity)
        })
      } else {
        toast.info(
          translate(
            'sidebar.revealCurrent.renameUnlisted',
            'This workspace isn’t listed in the sidebar right now, so it can’t be renamed there.'
          )
        )
      }
    },
    [stop]
  )

  const reveal = useCallback(
    (entry: LiveRequest, element: HTMLElement, depth: 1 | 2 | 3, container: HTMLElement) => {
      if (live.current !== entry) {
        return
      }
      if (element !== entry.revealedElement) {
        revealElementInScrollContainer(container, element, 'smooth')
        // One glow at a time: a deeper row taking over ends the bot row's.
        glow.current?.end()
        glow.current = entry.glow
          ? startBotsRevealGlow(container, entry.request.target, depth, element)
          : null
        entry.revealedElement = element
      }
      entry.revealedDepth = depth
    },
    []
  )

  // One pass over what has mounted: the deepest row wins; the bot row waits a frame for it.
  const attempt = useCallback(
    (entry: LiveRequest, last = false) => {
      const container = listRef.current
      const pageList = getBotMainConversationListElement()
      if ((!container && !pageList) || live.current !== entry) {
        return
      }
      const { target } = entry.request
      if (container && !entry.sought && !last) {
        entry.sought = seekDistantBotSidebarRow(container, target)
      }
      const wanted = wantedDepth(target)
      if (wanted > 1) {
        const sidebarDeep = container ? findBotsRevealElement(container, target, wanted) : null
        const pageDeep =
          !sidebarDeep && pageList ? findBotsRevealElement(pageList, target, wanted) : null
        const deep = sidebarDeep ?? pageDeep
        const deepContainer = sidebarDeep ? container : pageList
        if (deep && deepContainer) {
          reveal(entry, deep, wanted, deepContainer)
          // A worker line can move under a chat once the read lands; done only once it has.
          if (wanted === 2 || entry.settled) {
            finish(entry)
          }
          return
        }
      }
      if (entry.revealedDepth > 0) {
        return
      }
      const revealRow = (): void => {
        if (live.current !== entry || entry.revealedDepth > 0) {
          return
        }
        if (!container) {
          return
        }
        const row = findBotsRevealElement(container, target, 1)
        if (!row) {
          return
        }
        reveal(entry, row, 1, container)
        if (wanted === 1) {
          finish(entry)
        }
      }
      if (last) {
        revealRow()
        return
      }
      const frame = window.requestAnimationFrame(() => {
        entry.frames = entry.frames.filter((id) => id !== frame)
        revealRow()
      })
      entry.frames.push(frame)
    },
    [finish, listRef, reveal]
  )

  const settle = useCallback(
    (nonce: number) => {
      const entry = live.current
      if (!entry || entry.request.nonce !== nonce || entry.settled) {
        return
      }
      entry.settled = true
      // Two frames: a chat fold the request opens commits before the last look.
      const first = window.requestAnimationFrame(() => {
        const second = window.requestAnimationFrame(() => {
          if (live.current !== entry) {
            return
          }
          attempt(entry, true)
          finish(entry)
        })
        entry.frames.push(second)
      })
      entry.frames.push(first)
    },
    [attempt, finish]
  )

  // oxlint-disable-next-line react-doctor/effect-needs-cleanup -- stop(live.current) clears entry.timers on unmount and before each new request.
  useEffect(() => {
    const onRequest = (event: Event): void => {
      const detail =
        event instanceof CustomEvent
          ? (event.detail as ScrollToCurrentWorkspaceRevealRequestDetail | undefined)
          : undefined
      if (detail?.target?.type === 'sidebar-row') {
        return
      }
      const target = readSidebarRevealTarget()
      const keyboardBot = detail?.target?.keyboardBotEntryKey
      if (target.section !== 'bots' || (keyboardBot && keyboardBot !== target.entryKey)) {
        return
      }
      beforeRevealRef.current()
      const store = useAppStore.getState()
      // Opening a worker workspace unfolds its bot, so its line is the target.
      const preserveFolds =
        detail?.highlight === false && (keyboardBot || !target.worker)
          ? store.collapsedGroups
          : undefined
      const plan = planBotsRevealTarget(
        target,
        entriesRef.current,
        preserveFolds,
        detail?.keepFolds
      )
      for (const key of plan.toUnfold) {
        if (key === BOTS_GROUP_KEY ? botsFolded(store) : store.collapsedGroups.has(key)) {
          store.toggleCollapsedGroup(key)
        }
      }
      stop(live.current)
      nonceRef.current += 1
      const next: BotsRevealRequest = {
        target: plan.target,
        nonce: nonceRef.current,
        keepFolds: detail?.keepFolds,
        beginRename:
          plan.homeOwned &&
          (detail as { beginRename?: boolean } | undefined)?.beginRename === true &&
          target.worker !== undefined
      }
      const entry: LiveRequest = {
        request: next,
        // A passive reveal that kept a folded bot folded still tracks the chat or line in front.
        sourceKey: sidebarRevealTargetKey(
          preserveFolds || detail?.keepFolds ? target : plan.target
        ),
        revealedDepth: 0,
        revealedElement: null,
        glow: detail?.highlight !== false,
        // Nothing lists under a down host's row, and a bot-only target needs nothing below it.
        settled: plan.wanted === 1,
        sought: false,
        frames: [],
        timers: []
      }
      live.current = entry
      entry.timers.push(
        window.setTimeout(() => {
          attempt(entry, true)
          finish(entry)
        }, BOTS_REVEAL_MAX_WAIT_MS)
      )
      setRequest(next)
    }
    window.addEventListener(SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT, onRequest)
    return () => {
      window.removeEventListener(SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT, onRequest)
    }
  }, [attempt, finish, stop])

  const pending = useAppStoreFields(['activeView', 'pendingRevealWorktree'], (state) =>
    state.activeView === 'terminal' ? state.pendingRevealWorktree : null
  )
  useEffect(() => {
    if (!pending || pending.rowKey) {
      return
    }
    const frame = window.requestAnimationFrame(() => handPendingRevealToBots(pending))
    return () => window.cancelAnimationFrame(frame)
  }, [pending, entries, homeWorkers])

  const [pageListVersion, setPageListVersion] = useState(0)
  useEffect(
    () => subscribeBotMainConversationList(() => setPageListVersion((version) => version + 1)),
    []
  )

  // Rows mount as folds open and reads land: look again on each change to the list.
  useEffect(() => {
    const entry = live.current
    if (!request || !entry || entry.request.nonce !== request.nonce) {
      return
    }
    attempt(entry)
    let frame: number | null = null
    const onMutate = (): void => {
      if (frame !== null) {
        return
      }
      frame = window.requestAnimationFrame(() => {
        frame = null
        attempt(entry)
      })
    }
    const sidebarObserver = new MutationObserver(onMutate)
    const pageObserver = new MutationObserver(onMutate)
    const sidebarContainer = listRef.current
    const pageContainer = getBotMainConversationListElement()
    if (sidebarContainer) {
      sidebarObserver.observe(sidebarContainer, { childList: true, subtree: true })
    }
    if (pageContainer) {
      pageObserver.observe(pageContainer, { childList: true, subtree: true })
    }
    return () => {
      sidebarObserver.disconnect()
      pageObserver.disconnect()
      if (frame !== null) {
        window.cancelAnimationFrame(frame)
      }
    }
  }, [request, listShown, attempt, listRef, pageListVersion])

  // What is in front moved (another workspace, tab or view): the request is stale; drop it.
  useEffect(() => {
    if (!request) {
      return
    }
    return useAppStore.subscribe(() => {
      const entry = live.current
      if (
        entry?.request.nonce === request.nonce &&
        sidebarRevealTargetKey(readSidebarRevealTarget()) !== entry.sourceKey
      ) {
        stop(entry)
        setRequest((current) => (current?.nonce === request.nonce ? null : current))
      }
    })
  }, [request, stop])

  useEffect(
    () => () => {
      stop(live.current)
      glow.current?.end()
      glow.current = null
    },
    [stop]
  )

  const value = useMemo(() => ({ request, settle }), [request, settle])
  useLayoutEffect(() => {
    setPublishedBotsReveal(value)
  }, [value])
  useLayoutEffect(() => () => setPublishedBotsReveal(emptyReveal), [])
  return value
}
