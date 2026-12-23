// "Reveal current" for the Bots section: unfold the path to the row, then scroll it into view
// and flash it once the deepest row it can reach has mounted.
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { revealElementInScrollContainer } from '@/components/sidebar/worktree-list/navigation/worktree-sidebar-reveal'
import { readSidebarRevealTarget } from '@/components/sidebar/sidebar-reveal-target-state'
import {
  botWorkerLineRowKey,
  sidebarRevealTargetKey,
  type SidebarBotsRevealTarget
} from '../../../../shared/sidebar-list/sidebar-reveal-target'
import {
  findBotsRevealElement,
  planBotsRevealTarget,
  wantedDepth,
  type BotsRevealEntry
} from './bots-sidebar-reveal-dom'
import { startBotsRevealGlow, type BotsRevealGlow } from './bots-sidebar-reveal-glow'
import {
  useBotsRevealHandoff,
  RetainedBotsReveal,
  type BotsRevealIntent,
  type LiveBotsRevealRequest
} from './bots-sidebar-reveal-request'
import type { BotsRevealContextValue, BotsRevealRequest } from './bots-sidebar-reveal-context'
import { seekDistantBotSidebarRow } from './bot-sidebar-virtual-scroll'
import type { BotHomeWorkersEntry } from './use-bot-sidebar-arrangement'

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
  const live = useRef<LiveBotsRevealRequest | null>(null)
  const retained = useContext(RetainedBotsReveal)
  const glow = useRef<BotsRevealGlow | null>(null)
  const nonceRef = useRef(0)
  const entriesRef = useRef(entries)
  const beforeRevealRef = useRef(beforeReveal)
  useLayoutEffect(() => {
    entriesRef.current = entries
    beforeRevealRef.current = beforeReveal
  })

  const stop = useCallback(
    (entry: LiveBotsRevealRequest | null, retain = false) => {
      if (!retain) {
        retained?.set(null)
      }
      if (!entry) {
        return
      }
      live.current = null
      entry.frames.forEach((frame) => window.cancelAnimationFrame(frame))
      window.clearTimeout(entry.timer)
      if (retain && retained?.get() === entry.intent) {
        retained.set({ ...entry.intent, beginRename: entry.request.beginRename })
      }
    },
    [retained]
  )

  const finish = useCallback(
    (entry: LiveBotsRevealRequest) => {
      if (live.current !== entry) {
        return
      }
      const { request: finished, revealedDepth } = entry
      stop(entry)
      setRequest((current) => (current?.nonce === finished.nonce ? null : current))
      if (!finished.beginRename) {
        return
      }
      if (finished.target.worker && revealedDepth === 3 && entry.revealedElement?.isConnected) {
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
    (entry: LiveBotsRevealRequest, element: HTMLElement, depth: 1 | 2 | 3) => {
      const container = listRef.current
      if (!container || live.current !== entry) {
        return
      }
      if (element !== entry.revealedElement) {
        revealElementInScrollContainer(container, element, 'smooth')
        // One glow at a time: a deeper row taking over ends the bot row's.
        glow.current?.end()
        glow.current = entry.intent.glow
          ? startBotsRevealGlow(container, entry.request.target, depth, element)
          : null
        entry.revealedElement = element
      }
      entry.revealedDepth = depth
    },
    [listRef]
  )

  // One pass over what has mounted: the deepest row wins; the bot row waits a frame for it.
  const attempt = useCallback(
    (entry: LiveBotsRevealRequest, last = false) => {
      const container = listRef.current
      if (!container || live.current !== entry) {
        return
      }
      const { target } = entry.request
      if (!entry.sought && !last) {
        entry.sought = seekDistantBotSidebarRow(container, target)
      }
      const wanted = wantedDepth(target)
      if (wanted > 1) {
        const deep = findBotsRevealElement(container, target, wanted)
        if (deep) {
          reveal(entry, deep, wanted)
          // A worker line can move under a chat once the read lands; done only once it has.
          if (wanted === 2 || (entry.settled && (!entry.request.beginRename || last))) {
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
        const row = findBotsRevealElement(container, target, 1)
        if (!row) {
          return
        }
        reveal(entry, row, 1)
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

  const start = useCallback(
    (target: SidebarBotsRevealTarget, intent: BotsRevealIntent): void => {
      stop(live.current)
      beforeRevealRef.current()
      const { collapsedGroups } = useAppStore.getState()
      const preserveFolds = intent.keyboardBot ? collapsedGroups : undefined
      const plan = planBotsRevealTarget(target, entriesRef.current, preserveFolds, listRef.current)
      for (const key of plan.toUnfold) {
        if (collapsedGroups.has(key)) {
          appStoreActions.toggleCollapsedGroup(key)
        }
      }
      const next: BotsRevealRequest = {
        target: plan.target,
        nonce: ++nonceRef.current,
        renameRequested: intent.renameRequested,
        beginRename: plan.homeOwned && intent.beginRename && target.worker !== undefined
      }
      const entry: LiveBotsRevealRequest = {
        request: next,
        intent,
        revealedDepth: 0,
        revealedElement: null,
        // Nothing lists under a down host's row, and a bot-only target needs nothing below it.
        settled: plan.wanted === 1,
        sought: false,
        frames: []
      }
      live.current = entry
      retained?.set(intent)
      // An overdue handoff still gets the final lookup, with no new wait budget.
      entry.timer = window.setTimeout(
        () => {
          attempt(entry, true)
          finish(entry)
        },
        Math.max(0, intent.expiresAt - performance.now())
      )
      setRequest(next)
    },
    [attempt, finish, listRef, retained, stop]
  )

  useBotsRevealHandoff(start, entries, homeWorkers)

  // Rows mount as folds open and reads land: look again on each change to the list.
  useEffect(() => {
    const entry = live.current
    const container = listRef.current
    if (!request || !entry || entry.request.nonce !== request.nonce || !container) {
      return
    }
    attempt(entry)
    let frame: number | null = null
    const observer = new MutationObserver(() => {
      if (frame !== null) {
        return
      }
      frame = window.requestAnimationFrame(() => {
        frame = null
        attempt(entry)
      })
    })
    observer.observe(container, { childList: true, subtree: true })
    return () => {
      observer.disconnect()
      if (frame !== null) {
        window.cancelAnimationFrame(frame)
      }
    }
  }, [request, listShown, attempt, listRef])

  // A new request or a different front tab also supersedes a reveal awaiting remount.
  useLayoutEffect(() => {
    if (!request && !retained?.get()) {
      return undefined
    }
    return useAppStore.subscribe((state, previous) => {
      const entry = live.current
      const intent = entry?.intent ?? retained?.get()
      if (!intent) {
        return
      }
      if (
        (state.pendingRevealWorktree &&
          state.pendingRevealWorktree !== previous.pendingRevealWorktree) ||
        (state.pendingRevealSidebarRow &&
          state.pendingRevealSidebarRow !== previous.pendingRevealSidebarRow) ||
        sidebarRevealTargetKey(readSidebarRevealTarget()) !== intent.sourceKey
      ) {
        stop(entry)
        setRequest(null)
      }
    })
  }, [request, retained, stop])

  useEffect(
    () => () => {
      stop(live.current, retained !== null)
      glow.current?.end()
      glow.current = null
    },
    [retained, stop]
  )

  return useMemo(() => ({ request, settle }), [request, settle])
}
