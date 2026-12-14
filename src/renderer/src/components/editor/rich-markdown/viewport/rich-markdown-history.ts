import type { HistorySwipeDirection } from '../../../../../../shared/history-swipe/history-swipe-gesture'

import { useAppStore } from '@/store/index'
import { editorViewTab } from '@/store/slices/editor/tabs/editor-view-placement'
import { scrollTopCache, setWithLRU } from '../../model-lifetime/retention/editor-view-state-cache'

type Position = { tabId: string; cacheKey: string; top: number }
type Trail = Record<HistorySwipeDirection, Position[]>
const trails = new Map<string, Trail>()
const mounted = new Map<string, RichMarkdownHistory>()

export function captureRichMarkdownLink(fileId: string, viewId?: string) {
  const source = editorViewTab(useAppStore.getState(), fileId, viewId)
  const history = source && mounted.get(source.id)
  if (!source || !history) {
    return undefined
  }
  const position = history.position()
  return (targetId: string): void => {
    const state = useAppStore.getState()
    const target = state.findTabForEntityInGroup(
      source.worktreeId,
      source.groupId,
      targetId,
      'editor'
    )
    if (!target || target.id === source.id) {
      return
    }
    history.recordJump(position)
    transfer(source.id, target.id, history.trail)
  }
}

function transfer(from: string, to: string, trail: Trail): void {
  trails.delete(from)
  setWithLRU(trails, to, trail)
  const target = mounted.get(to)
  if (target) {
    target.trail = trail
    if (target === hovered) {
      publish(target)
    }
  }
}

const listeners = new Set<() => void>()
let hovered: RichMarkdownHistory | null = null

export function subscribeRichMarkdownHistory(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function publish(history: RichMarkdownHistory | null): void {
  hovered = history
  for (const listener of listeners) {
    listener()
  }
}

export function hoveredRichMarkdownHistory(): RichMarkdownHistory | null {
  return hovered
}

export class RichMarkdownHistory {
  trail: Trail

  constructor(
    private tabId: string,
    private cacheKey: string,
    private root: HTMLElement,
    private container: HTMLElement,
    private restore: (top: number) => void
  ) {
    this.trail = trails.get(tabId) ?? { back: [], forward: [] }
    mounted.set(tabId, this)
    root.addEventListener('mouseenter', this.enter)
    root.addEventListener('mouseleave', this.leave)
    if (root.matches(':hover')) {
      this.enter()
    }
  }

  private enter = (): void => {
    publish(this)
  }

  private leave = (): void => {
    if (hovered === this) {
      publish(null)
    }
  }

  dispose(): void {
    this.root.removeEventListener('mouseenter', this.enter)
    this.root.removeEventListener('mouseleave', this.leave)
    if (mounted.get(this.tabId) === this) {
      mounted.delete(this.tabId)
    }
    this.leave()
  }

  position(): Position {
    return { tabId: this.tabId, cacheKey: this.cacheKey, top: this.container.scrollTop }
  }

  recordJump(position = this.position()): void {
    const { back, forward } = this.trail
    const last = back.at(-1)
    if (last?.tabId !== position.tabId || last.top !== position.top) {
      back.push(position)
    }
    if (back.length > 100) {
      back.shift()
    }
    forward.length = 0
    if (hovered === this) {
      publish(this)
    }
  }

  canNavigate(direction: HistorySwipeDirection): boolean {
    return this.trail[direction].length > 0
  }

  navigate(direction: HistorySwipeDirection): boolean {
    const { trail, tabId } = this
    const opposite = direction === 'back' ? trail.forward : trail.back
    const state = useAppStore.getState()
    const worktreeId = state.activeWorktreeId
    const tabs = worktreeId ? state.unifiedTabsByWorktree[worktreeId] : undefined
    const source = tabs?.find((tab) => tab.id === tabId)
    while (trail[direction].length) {
      const target = trail[direction].pop()!
      if (target.tabId === tabId) {
        opposite.push(this.position())
        this.restore(target.top)
        publish(this)
        return true
      }
      // Never reopen closed tabs or route a stale entry to a different pane.
      if (
        !worktreeId ||
        !source ||
        !tabs?.some((tab) => tab.id === target.tabId && tab.groupId === source.groupId)
      ) {
        continue
      }
      opposite.push(this.position())
      transfer(tabId, target.tabId, trail)
      setWithLRU(scrollTopCache, target.cacheKey, target.top)
      state.activateTab(target.tabId, { worktreeId })
      return true
    }
    publish(this)
    return false
  }
}
