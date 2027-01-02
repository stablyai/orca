import React, { useRef } from 'react'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import {
  openWebsiteDialog,
  reloadWebsite,
  unpinWebsite
} from '@/components/websites/pinned-website-store'
import { isWebsitePageKey, websiteIdOfPageKey } from '#shared/browser/pinned-websites'
import { useTranslate } from '@/i18n/use-translate'
import {
  movePluginPageOutOfMore,
  stepPluginPage,
  type PluginPageLayout,
  type PluginPageMove
} from './plugin-page-arrangement'
import { focusPluginPageIcon, savePluginPageMove, setPluginPageHidden } from './plugin-pages'

const leavesMore = (layout: PluginPageLayout, id: string, move: PluginPageMove | null): boolean =>
  layout.more.includes(id) && move?.visible.includes(id) === true

/**
 * Alt+arrow along the list, in the direction it is drawn. Returns whether the key was one of these. A row in More
 * handles its own, passing `closeMore`.
 */
export function movePluginPageByKey(
  event: React.KeyboardEvent,
  layout: PluginPageLayout,
  vertical: boolean,
  closeMore?: () => void
): boolean {
  const id =
    event.target instanceof HTMLElement
      ? event.target.closest<HTMLElement>('[data-plugin-page]')?.dataset.pluginPage
      : undefined
  if (!id || !event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) {
    return false
  }
  const inMore = layout.more.includes(id)
  if (inMore && !closeMore) {
    return false
  }
  const upDown = vertical || inMore
  const [back, forward] = upDown ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight']
  if (event.key !== back && event.key !== forward) {
    return false
  }
  const delta = event.key === back ? -1 : 1
  event.preventDefault()
  event.stopPropagation()
  const move = stepPluginPage(layout, id, delta)
  if (savePluginPageMove(layout, id, move)) {
    if (leavesMore(layout, id, move)) {
      closeMore?.()
    }
    focusPluginPageIcon(id)
  }
  return true
}

function WebsiteMenuStart({ websiteId }: { websiteId: string }): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <ContextMenuItem onSelect={() => reloadWebsite(websiteId)}>
        {t('browser.navigation.reload', 'Reload')}
      </ContextMenuItem>
      <ContextMenuItem onSelect={() => openWebsiteDialog({ kind: 'edit', websiteId })}>
        {t('websites.edit', 'Edit website…')}
      </ContextMenuItem>
      <ContextMenuSeparator />
    </>
  )
}

/** The right-click menu of one page icon, or of its row in More. `children` holds the trigger. */
export function PluginPageMenu({
  tabKey,
  layout,
  vertical,
  onMovedOutOfMore,
  children
}: {
  tabKey: string
  layout: PluginPageLayout
  vertical: boolean
  onMovedOutOfMore?: () => void
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const focusAfter = useRef<(string | undefined)[]>([tabKey])
  const dismissedOutside = useRef(false)
  const websiteId = isWebsitePageKey(tabKey) ? websiteIdOfPageKey(tabKey) : null
  const upDown = vertical || layout.more.includes(tabKey)
  const outOfMore = movePluginPageOutOfMore(layout, tabKey)
  const earlier = stepPluginPage(layout, tabKey, -1)
  const later = stepPluginPage(layout, tabKey, 1)
  const moveTo = (move: PluginPageMove | null) => (): void => {
    // Leaving More unmounts this menu before its close handler could restore focus.
    if (savePluginPageMove(layout, tabKey, move)) {
      if (leavesMore(layout, tabKey, move)) {
        onMovedOutOfMore?.()
      }
      focusPluginPageIcon(tabKey)
    }
  }
  const hide = (): void => {
    const shown = [...layout.visible, ...layout.more]
    const index = shown.indexOf(tabKey)
    focusAfter.current = [shown[index + 1], shown[index - 1]]
    setPluginPageHidden(tabKey, true)
  }
  return (
    <ContextMenu>
      {children}
      <ContextMenuContent
        onInteractOutside={() => {
          dismissedOutside.current = true
        }}
        onCloseAutoFocus={(event) => {
          // Focus stays where an outside click put it; the menu itself leaves it alone then.
          if (dismissedOutside.current) {
            dismissedOutside.current = false
            return
          }
          event.preventDefault()
          focusPluginPageIcon(...focusAfter.current)
        }}
      >
        {websiteId ? <WebsiteMenuStart websiteId={websiteId} /> : null}
        {outOfMore ? (
          <ContextMenuItem onSelect={moveTo(outOfMore)}>
            {t('pluginPages.moveOutOfMore', 'Move out of More')}
          </ContextMenuItem>
        ) : null}
        <ContextMenuItem disabled={!earlier} onSelect={moveTo(earlier)}>
          {upDown ? t('activityBar.moveUp', 'Move up') : t('activityBar.moveLeft', 'Move left')}
        </ContextMenuItem>
        <ContextMenuItem disabled={!later} onSelect={moveTo(later)}>
          {upDown
            ? t('activityBar.moveDown', 'Move down')
            : t('activityBar.moveRight', 'Move right')}
        </ContextMenuItem>
        <ContextMenuItem onSelect={hide}>{t('activityBar.hide', 'Hide')}</ContextMenuItem>
        {websiteId ? (
          <ContextMenuItem onSelect={() => void unpinWebsite(websiteId)}>
            {t('websites.unpin', 'Unpin website')}
          </ContextMenuItem>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  )
}

/** A page's row in a More menu; `children` is its menu item. */
export function PluginPageMoreRow({
  tabKey,
  layout,
  vertical,
  closeMore,
  children
}: {
  tabKey: string
  layout: PluginPageLayout
  vertical: boolean
  closeMore: () => void
  children: React.ReactElement
}): React.JSX.Element {
  return (
    <PluginPageMenu
      tabKey={tabKey}
      layout={layout}
      vertical={vertical}
      onMovedOutOfMore={closeMore}
    >
      <ContextMenuTrigger
        asChild
        data-plugin-page={tabKey}
        onKeyDown={(event) => movePluginPageByKey(event, layout, vertical, closeMore)}
      >
        {children}
      </ContextMenuTrigger>
    </PluginPageMenu>
  )
}
