import { translateMain } from '../i18n/main-i18n'
import {
  MAX_MENU_BAR_ACTIVITY_ITEMS_PER_SECTION,
  type MenuBarActivityItem,
  type MenuBarActivityItemStatus,
  type MenuBarActivitySnapshot,
  type MenuBarActivityTarget
} from '../../shared/tray/menu-bar-activity-types'
import type { TrayMenuItem } from './mac-menu-bar-tray'
import { safeMenuAction } from './system-tray-menu'

const MAX_TITLE_CHARS = 38
const MAX_CONTEXT_CHARS = 24

function truncateLabel(value: string, maxChars: number): string {
  const normalized = value.replace(/\s+/g, ' ').trim()
  if (normalized.length <= maxChars) {
    return normalized
  }
  const sliced = normalized.slice(0, maxChars - 1)
  const lastCode = sliced.charCodeAt(sliced.length - 1)
  const safe = lastCode >= 0xd800 && lastCode <= 0xdbff ? sliced.slice(0, -1) : sliced
  return `${safe.trimEnd()}…`
}

function formatStatusLabel(status: MenuBarActivityItemStatus): string {
  switch (status) {
    case 'needs-you':
      return translateMain('tray.activityStatus.needsYou', 'Needs you')
    case 'failed':
      return translateMain('tray.activityStatus.failed', 'Failed')
    case 'done':
      return translateMain('tray.activityStatus.done', 'Done')
    case 'unread':
      return translateMain('tray.activityStatus.unread', 'Unread')
    case 'working':
      return translateMain('tray.activityStatus.working', 'Working')
  }
}

export function formatMenuBarActivityItemLabel(item: MenuBarActivityItem): string {
  const title = truncateLabel(item.title, MAX_TITLE_CHARS)
  const status = formatStatusLabel(item.status)
  const context = item.context ? truncateLabel(item.context, MAX_CONTEXT_CHARS) : ''
  const parts = [title]
  if (context && context.toLowerCase() !== title.toLowerCase()) {
    parts.push(context)
  }
  parts.push(status)
  return parts.join(' · ')
}

function formatTargetIdentity(item: MenuBarActivityItem): string {
  const { target } = item
  if (target.kind === 'bot') {
    return JSON.stringify([
      'bot',
      item.key,
      target.hostId,
      target.homeWorkspaceKey,
      target.botId,
      target.sessionId ?? ''
    ])
  }
  return JSON.stringify([
    'workspace',
    item.key,
    target.executionHostId ?? '',
    target.worktreeId,
    target.paneKey ?? '',
    target.isChat === true
  ])
}

function buildItemRow(
  item: MenuBarActivityItem,
  id: `unread:${number}` | `working:${number}`,
  onSelectActivityItem: (target: MenuBarActivityTarget) => void
): TrayMenuItem {
  return {
    id,
    label: formatMenuBarActivityItemLabel(item),
    targetIdentity: formatTargetIdentity(item),
    click: safeMenuAction(() => onSelectActivityItem(item.target))
  }
}

/** Build the dynamic Unread & Working macOS menu bar dropdown sections above the standard actions. */
export function buildMenuBarActivityMenuItems(
  snapshot: MenuBarActivitySnapshot,
  handlers: {
    onOpenActivityInbox?: () => void
    onSelectActivityItem?: (target: MenuBarActivityTarget) => void
  }
): TrayMenuItem[] {
  const { onOpenActivityInbox, onSelectActivityItem } = handlers
  const unreadItems = snapshot.unread.slice(0, MAX_MENU_BAR_ACTIVITY_ITEMS_PER_SECTION)
  const workingItems = snapshot.working.slice(0, MAX_MENU_BAR_ACTIVITY_ITEMS_PER_SECTION)
  const hasUnread = unreadItems.length > 0
  const hasWorking = workingItems.length > 0
  if (!hasUnread && !hasWorking) {
    return []
  }

  const items: TrayMenuItem[] = []
  const select = onSelectActivityItem ?? (() => {})

  if (hasUnread) {
    const unreadCount = Math.max(snapshot.unreadTotal, unreadItems.length)
    items.push({
      label: translateMain('tray.unreadSectionHeader', 'Unread ({{count}})', {
        count: unreadCount
      }),
      enabled: false
    })
    for (let i = 0; i < unreadItems.length; i++) {
      items.push(buildItemRow(unreadItems[i]!, `unread:${i}`, select))
    }
    const unreadOverflow = unreadCount - unreadItems.length
    if (unreadOverflow > 0) {
      items.push({
        label: translateMain('tray.moreItems', '+{{count}} more…', { count: unreadOverflow }),
        enabled: false
      })
    }
    if (onOpenActivityInbox) {
      items.push({
        id: 'open-activity',
        label: translateMain('tray.openActivityInbox', 'Open Activity Inbox'),
        click: safeMenuAction(onOpenActivityInbox)
      })
    }
  }

  if (hasUnread && hasWorking) {
    items.push({ type: 'separator' })
  }

  if (hasWorking) {
    const workingCount = Math.max(snapshot.workingTotal, workingItems.length)
    items.push({
      label: translateMain('tray.workingSectionHeader', 'Working ({{count}})', {
        count: workingCount
      }),
      enabled: false
    })
    for (let i = 0; i < workingItems.length; i++) {
      items.push(buildItemRow(workingItems[i]!, `working:${i}`, select))
    }
    const workingOverflow = workingCount - workingItems.length
    if (workingOverflow > 0) {
      items.push({
        label: translateMain('tray.moreItems', '+{{count}} more…', { count: workingOverflow }),
        enabled: false
      })
    }
  }

  items.push({ type: 'separator' })
  return items
}
