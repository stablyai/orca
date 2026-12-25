/// <reference types="chrome" />
import type {
  BrowserExtensionContextMenuGroup,
  BrowserExtensionContextMenuItem
} from '../../../../shared/browser/extensions/browser-extension-context-menu-types'
import { sameId } from './browser-extension-context-menu-model'
import { redactKagiSessionToken } from '../../../../shared/browser/navigation/browser-url'
import { matchesExtensionMatchPattern } from '../../../../shared/browser/extensions/browser-extension-match-pattern'
import { ellipsizeCodeUnits } from '../../../../shared/text/surrogate-safe-text-slice'
import type { StoredContextMenuItem } from '../profile-storage/browser-extension-profile-state-store'

/** Which extension menu items a right-click (or the toolbar menu) shows, and what a click reports. */

type MenuItemId = string | number

export const ACTION_MENU_CONTEXTS = ['action', 'browser_action', 'page_action'] as const

const MEDIA_CONTEXTS: ReadonlySet<string> = new Set(['image', 'video', 'audio'])

/** What was right-clicked, in the terms context menu filters use. */
export type ContextMenuTarget = {
  contexts: ReadonlySet<string>
  pageUrl: string
  frameUrl?: string
  linkUrl?: string
  srcUrl?: string
  selectionText?: string
}

export type ContextMenuParamsLike = {
  pageURL?: string
  frameURL?: string
  linkURL?: string
  srcURL?: string
  mediaType?: string
  selectionText?: string
  isEditable?: boolean
}

/** Chromium: 'page' applies only when no link, selection, editable or media context does. */
export function contextMenuTargetFromParams(
  params: ContextMenuParamsLike,
  pageUrl: string,
  inSubframe: boolean
): ContextMenuTarget {
  return redactContextMenuTarget(contextMenuTargetForChecks(params, pageUrl, inSubframe))
}

function isFileUrl(url: string | undefined): boolean {
  return url !== undefined && /^file:/i.test(url)
}

function isActionMenuTarget(target: ContextMenuTarget): boolean {
  return ACTION_MENU_CONTEXTS.some((context) => target.contexts.has(context))
}

export function redactContextMenuTarget(target: ContextMenuTarget): ContextMenuTarget {
  const hasFileDocument = isFileUrl(target.pageUrl) || isFileUrl(target.frameUrl)
  const { frameUrl, linkUrl, srcUrl, selectionText, ...rest } = target
  return {
    ...rest,
    pageUrl: isFileUrl(target.pageUrl) ? '' : redactKagiSessionToken(target.pageUrl),
    ...(frameUrl && !isFileUrl(frameUrl) ? { frameUrl: redactKagiSessionToken(frameUrl) } : {}),
    ...(linkUrl && !isFileUrl(linkUrl) ? { linkUrl } : {}),
    ...(srcUrl && !isFileUrl(srcUrl) ? { srcUrl } : {}),
    ...(!hasFileDocument && selectionText ? { selectionText } : {})
  }
}

// Raw document URLs are transient inputs to extension eligibility checks only.
export function contextMenuTargetForChecks(
  params: ContextMenuParamsLike,
  pageUrl: string,
  inSubframe: boolean
): ContextMenuTarget {
  const contexts = new Set<string>()
  if (params.linkURL) {
    contexts.add('link')
  }
  if (params.isEditable) {
    contexts.add('editable')
  }
  if (params.selectionText) {
    contexts.add('selection')
  }
  if (params.mediaType && MEDIA_CONTEXTS.has(params.mediaType)) {
    contexts.add(params.mediaType)
  }
  if (contexts.size === 0) {
    contexts.add('page')
  }
  if (inSubframe) {
    contexts.add('frame')
  }
  return {
    contexts,
    pageUrl,
    ...(inSubframe && params.frameURL ? { frameUrl: params.frameURL } : {}),
    ...(params.linkURL ? { linkUrl: params.linkURL } : {}),
    ...(params.srcURL ? { srcUrl: params.srcURL } : {}),
    ...(params.selectionText ? { selectionText: params.selectionText } : {})
  }
}

function matchesAny(patterns: string[] | undefined, url: string | undefined): boolean {
  return (
    !patterns?.length ||
    (url !== undefined && patterns.some((pattern) => matchesExtensionMatchPattern(pattern, url)))
  )
}

/** Chromium: target patterns filter only link and media contexts, each by its own URL; one match is enough. */
function contextApplies(item: StoredContextMenuItem, target: ContextMenuTarget): boolean {
  return (
    item.contexts.includes('all') ||
    item.contexts.some((context) => {
      if (!target.contexts.has(context)) {
        return false
      }
      if (context === 'link') {
        return matchesAny(item.targetUrlPatterns, target.linkUrl)
      }
      return !MEDIA_CONTEXTS.has(context) || matchesAny(item.targetUrlPatterns, target.srcUrl)
    })
  )
}

function itemApplies(item: StoredContextMenuItem, target: ContextMenuTarget): boolean {
  if (!item.visible) {
    return false
  }
  // Extensions run with allowFileAccess: false, so page/frame menus must never expose file:// pages.
  if (!isActionMenuTarget(target) && (isFileUrl(target.pageUrl) || isFileUrl(target.frameUrl))) {
    return false
  }
  return (
    contextApplies(item, target) &&
    matchesAny(item.documentUrlPatterns, target.frameUrl ?? target.pageUrl)
  )
}

const MAX_SELECTION_IN_TITLE = 50

/** %s → the selection (as Chrome truncates it); in the title, single & are mnemonics and && a literal &. */
export function formatContextMenuTitle(title: string, selectionText: string | undefined): string {
  const selection = ellipsizeCodeUnits(selectionText ?? '', MAX_SELECTION_IN_TITLE)
  // Why split first: Chrome substitutes %s in the raw title, and only the title's own & are mnemonics.
  return title
    .split('%s')
    .map((part) => part.replace(/&(&?)/g, (_match, literal: string) => literal))
    .join(selection)
}

export function visibleContextMenuTree(
  items: StoredContextMenuItem[],
  target: ContextMenuTarget,
  parentId?: MenuItemId
): BrowserExtensionContextMenuItem[] {
  return items
    .filter((item) =>
      parentId === undefined ? item.parentId === undefined : sameId(item.parentId, parentId)
    )
    .filter((item) => itemApplies(item, target))
    .flatMap((item): BrowserExtensionContextMenuItem[] => {
      const hasChildren = items.some((candidate) => sameId(candidate.parentId, item.id))
      const children = hasChildren ? visibleContextMenuTree(items, target, item.id) : []
      // Why: a parent whose children were all filtered out is an empty submenu.
      if (hasChildren && children.length === 0) {
        return []
      }
      return [
        {
          key: JSON.stringify(item.id),
          title: formatContextMenuTitle(item.title ?? '', target.selectionText),
          type: item.type,
          checked: item.checked === true,
          enabled: item.enabled,
          children
        }
      ]
    })
}

/** Chrome: one normal top-level item shows inline; others go under a submenu named after the extension. */
export function arrangeExtensionContextMenuGroup(
  extensionId: string,
  extensionName: string,
  tree: BrowserExtensionContextMenuItem[]
): BrowserExtensionContextMenuGroup | null {
  const items = tree.filter((item) => item.type !== 'separator' || tree.length > 1)
  if (items.length === 0) {
    return null
  }
  if (items.length === 1 && items[0].type === 'normal') {
    return { extensionId, items }
  }
  return {
    extensionId,
    items: [
      {
        key: '',
        title: extensionName,
        type: 'normal',
        checked: false,
        enabled: true,
        children: items
      }
    ]
  }
}

/** chrome.contextMenus.OnClickData for a page right-click. */
export function buildContextMenuOnClickData(args: {
  item: StoredContextMenuItem
  target: ContextMenuTarget
  frameId: number
  editable: boolean
  mediaType?: string
  wasChecked?: boolean
  checked?: boolean
}): chrome.contextMenus.OnClickData {
  const { item } = args
  const target = redactContextMenuTarget(args.target)
  return {
    menuItemId: item.id,
    ...(item.parentId !== undefined ? { parentMenuItemId: item.parentId } : {}),
    ...(args.mediaType === 'image' || args.mediaType === 'video' || args.mediaType === 'audio'
      ? { mediaType: args.mediaType }
      : {}),
    ...(target.linkUrl ? { linkUrl: target.linkUrl } : {}),
    ...(target.srcUrl ? { srcUrl: target.srcUrl } : {}),
    pageUrl: target.pageUrl,
    ...(target.frameUrl ? { frameUrl: target.frameUrl } : {}),
    frameId: args.frameId,
    ...(target.selectionText ? { selectionText: target.selectionText } : {}),
    editable: args.editable,
    ...(args.wasChecked !== undefined ? { wasChecked: args.wasChecked } : {}),
    ...(args.checked !== undefined ? { checked: args.checked } : {})
  }
}
