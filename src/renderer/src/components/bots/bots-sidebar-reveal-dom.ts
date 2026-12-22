// Finding and flashing the Bots section's rows for "Reveal current", by the attributes each row carries.
import { isWorkspaceOwnedByThisWindow } from '@/lib/workspace/ownership/window-ownership-client'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  BOTS_GROUP_KEY,
  BOT_GROUPS_GROUP_KEY,
  getLineageGroupKey,
  getWorktreeLineageGroupKey
} from '../../../../shared/sidebar-list/sections/group-keys'
import type { SidebarBotsRevealTarget } from '../../../../shared/sidebar-list/sidebar-reveal-target'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'

export type BotsRevealEntry = {
  id: string
  home: { id: string; executionHostId?: ExecutionHostId | null }
}

export type BotsRevealKind = 'all' | 'bot' | 'group'

export function matchesBotsRevealKind(
  revealKind: BotsRevealKind,
  target: Pick<SidebarBotsRevealTarget, 'isGroup'>
): boolean {
  if (revealKind === 'group') {
    return Boolean(target.isGroup)
  }
  return revealKind === 'bot' ? !target.isGroup : true
}

export function unfoldRevealGroups(
  collapsedGroups: ReadonlySet<string>,
  toggleCollapsedGroup: (key: string) => void,
  keys: Iterable<string>
): void {
  for (const key of keys) {
    if (collapsedGroups.has(key)) {
      toggleCollapsedGroup(key)
    }
  }
}

export function observeBotsRevealContainer(
  container: HTMLElement,
  onMutate: () => void
): () => void {
  let frame: number | null = null
  const observer = new MutationObserver(() => {
    if (frame !== null) {
      return
    }
    frame = window.requestAnimationFrame(() => {
      frame = null
      onMutate()
    })
  })
  observer.observe(container, { childList: true, subtree: true })
  return () => {
    observer.disconnect()
    if (frame !== null) {
      window.cancelAnimationFrame(frame)
    }
  }
}

/** Scope a reveal target to what this window draws: a popped-out bot is a marker row with no fold. */
export function planBotsRevealTarget(
  target: SidebarBotsRevealTarget,
  entries: readonly BotsRevealEntry[],
  preserveFolds?: ReadonlySet<string>,
  foldGroupKey = target.isGroup ? BOT_GROUPS_GROUP_KEY : BOTS_GROUP_KEY
): {
  target: SidebarBotsRevealTarget
  wanted: 1 | 2 | 3
  homeOwned: boolean
  toUnfold: Set<string>
} {
  const matched = entries.find((candidate) => candidate.id === target.entryKey)
  const homeId = matched?.home.id ?? null
  // When the entry isn't in `entries` yet (not loaded or filtered), preserve single-window reveal.
  const homeOwned = matched
    ? isWorkspaceOwnedByThisWindow(
        folderWorkspaceKey(matched.home.id),
        matched.home.executionHostId
      )
    : true
  const homeGroup = homeId ? getLineageGroupKey(folderWorkspaceKey(homeId)) : null
  const rowOnly = !homeOwned || (homeGroup && preserveFolds?.has(homeGroup))
  const scoped = rowOnly ? { ...target, chatId: undefined, worker: undefined } : target
  const wanted = wantedDepth(scoped)
  const toUnfold = new Set<string>([foldGroupKey])
  if (wanted > 1 && homeGroup) {
    toUnfold.add(homeGroup)
    if (wanted === 3) {
      target.worker?.ancestors.forEach((ancestor) =>
        toUnfold.add(getWorktreeLineageGroupKey(ancestor))
      )
    }
  }
  return { target: scoped, wanted, homeOwned, toUnfold }
}

export const FLASH_MS = 1500
const FLASH_CLASS = 'scroll-to-current-workspace-reveal-highlight'

/** 1 the bot's or group's row, 2 a chat row, 3 a worker line. */
export function wantedDepth(target: SidebarBotsRevealTarget): 1 | 2 | 3 {
  if (target.hostDown) {
    return 1
  }
  return target.worker ? 3 : target.chatId ? 2 : 1
}

function escapeAttribute(value: string): string {
  return typeof CSS !== 'undefined' && CSS.escape
    ? CSS.escape(value)
    : value.replace(/["\\]/g, '\\$&')
}

/** The row each depth names, inside the bot's own entry. */
export function findBotsRevealElement(
  container: HTMLElement,
  target: Pick<SidebarBotsRevealTarget, 'entryKey' | 'chatId' | 'worker'>,
  depth: 1 | 2 | 3
): HTMLElement | null {
  const entry = container.querySelector<HTMLElement>(
    `[data-bot-sidebar-entry="${escapeAttribute(target.entryKey)}"]`
  )
  if (!entry) {
    return null
  }
  if (depth === 3 && target.worker) {
    return entry.querySelector<HTMLElement>(
      `[data-bot-sidebar-line="${escapeAttribute(target.worker.identity)}"] [data-worktree-card-surface]`
    )
  }
  if (depth === 2 && target.chatId) {
    return entry.querySelector<HTMLElement>(
      `[data-bot-sidebar-chat="${escapeAttribute(target.chatId)}"]`
    )
  }
  return depth === 1 ? entry.querySelector<HTMLElement>('[data-worktree-card-surface]') : null
}

export function flashRevealedRow(element: HTMLElement): void {
  element.classList.remove(FLASH_CLASS)
  // Restarts the glow when the same row is revealed again.
  void element.offsetWidth
  element.classList.add(FLASH_CLASS)
  window.setTimeout(() => element.classList.remove(FLASH_CLASS), FLASH_MS)
}

export function clearRevealFlash(element: HTMLElement): void {
  element.classList.remove(FLASH_CLASS)
}

/** Puts the glow back on a row that re-rendered or remounted mid-glow (a chat opening moves its
 *  worker lines); a no-op while it still has it. */
export function keepRevealFlash(element: HTMLElement): void {
  if (!element.classList.contains(FLASH_CLASS)) {
    element.classList.add(FLASH_CLASS)
  }
}
