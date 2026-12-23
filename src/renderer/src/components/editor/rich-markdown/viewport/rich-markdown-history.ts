import type { HistorySwipeDirection } from '../../../../../../shared/history-swipe/history-swipe-gesture'

import { useAppStore } from '@/store/index'
import {
  editorPlacementIndex,
  firstOpenFileById
} from '@/store/slices/editor/tabs/workspace-editor-files'
import { editorViewTab } from '@/store/slices/editor/tabs/editor-view-placement'
import type { EditorOpenResult } from '@/store/slices/editor/types/editor-open-link-intent'
import {
  editorViewCacheKey,
  scrollTopCache,
  setWithLRU
} from '../../model-lifetime/retention/editor-view-state-cache'

type Position = { tabId: string; top: number }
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
  return (view: EditorOpenResult, anchor?: string | null): void => {
    if (view.groupId !== source.groupId) {
      return
    }
    if (view.viewStateId === source.id) {
      if (anchor) {
        history.recordJump(position)
      }
      return
    }
    history.recordJump(position)
    transfer(source.id, view.viewStateId, history.trail)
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
    private root: HTMLElement,
    private container: HTMLElement,
    private restore: (top: number) => void
  ) {
    this.trail = trails.get(tabId) ?? { back: [], forward: [] }
    setWithLRU(trails, tabId, this.trail)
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
    return { tabId: this.tabId, top: this.container.scrollTop }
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
    return this.trail[direction].some((position) => this.destination(position) !== undefined)
  }

  private destination(position: Position) {
    const state = useAppStore.getState()
    const worktreeId = state.activeWorktreeId
    if (!worktreeId) {
      return undefined
    }
    const { tabById, workspaceByTabId } = editorPlacementIndex(state.unifiedTabsByWorktree)
    if (
      workspaceByTabId.get(this.tabId) !== worktreeId ||
      workspaceByTabId.get(position.tabId) !== worktreeId
    ) {
      return undefined
    }
    const source = tabById.get(this.tabId)
    const target = tabById.get(position.tabId)
    if (!source || !target || target.groupId !== source.groupId) {
      return undefined
    }
    const file = firstOpenFileById(state.openFiles, target.entityId)
    return file ? { worktreeId, file } : undefined
  }

  navigate(direction: HistorySwipeDirection): boolean {
    const { trail, tabId } = this
    const opposite = direction === 'back' ? trail.forward : trail.back
    while (trail[direction].length) {
      const target = trail[direction].pop()!
      const destination = this.destination(target)
      if (!destination) {
        continue
      }
      opposite.push(this.position())
      if (target.tabId === tabId) {
        this.restore(target.top)
        publish(this)
        return true
      }
      const { file, worktreeId } = destination
      const key = `${editorViewCacheKey(file, target.tabId)}:rich`
      transfer(tabId, target.tabId, trail)
      setWithLRU(scrollTopCache, key, target.top)
      useAppStore.getState().activateTab(target.tabId, { worktreeId })
      return true
    }
    publish(this)
    return false
  }
}
