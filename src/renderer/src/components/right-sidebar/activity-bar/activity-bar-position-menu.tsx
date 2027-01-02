import React, { useRef, useState } from 'react'
import { Power } from 'lucide-react'
import { toast } from 'sonner'
import type { ActiveRightSidebarTab, ActivityBarPosition } from '#shared/ui-chrome/ui-chrome-types'
import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator
} from '@/components/ui/context-menu'
import { track } from '@/diagnostics/telemetry/telemetry'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { isPluginPageArrangementId } from '#shared/plugins/frames/plugin-tab-key'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { ActivityBarItem } from './activity-bar-buttons'
import { moveStripActivity, reorderActivityOrders } from './activity-bar-arrangement'
import { scheduleActivityBarFocusHandoff } from './activity-bar-focus-handoff'
import { usePluginPanelsStore } from '@/store/plugins/catalog/plugin-contribution-catalog'
import { appStoreActions } from '@/store/actions'

async function disableActivityBarPlugin(
  pluginKey: string,
  t: Translate,
  setDisabling: (disabling: boolean) => void
): Promise<void> {
  setDisabling(true)
  try {
    const plugins = await window.api.plugins.setEnabled({ pluginKey, enabled: false })
    usePluginPanelsStore.getState().setPlugins(plugins)
  } catch {
    toast.error(
      t('auto.components.right.sidebar.activityBar.disableFailed', 'Could not disable plugin.')
    )
  } finally {
    setDisabling(false)
  }
}

export type ActivityBarPositionMenuProps = {
  currentPosition: ActivityBarPosition
  onChangePosition: (pos: ActivityBarPosition) => void
  pluginKey?: string | null
  itemId?: string | null
  activeTab: ActiveRightSidebarTab
  items: ActivityBarItem[]
  isBotPage?: boolean
  /** Top layout: moves run only among the tabs in the strip, not those under More. */
  stripItemIds?: ReadonlySet<string>
}

export function ActivityBarPositionMenu({
  currentPosition,
  onChangePosition,
  pluginKey,
  itemId,
  activeTab,
  items,
  isBotPage = false,
  stripItemIds
}: ActivityBarPositionMenuProps): React.JSX.Element {
  const t = useTranslate()
  const hidden = useAppStoreKey('activityBarHidden')
  const setHidden = appStoreActions.setActivityBarHidden
  const order = useAppStoreKey('activityBarOrder')
  const botOrder = useAppStoreKey('activityBarBotOrder')
  const setOrder = appStoreActions.setActivityBarOrder
  const setBotOrder = appStoreActions.setActivityBarBotOrder
  const shown = items.filter((item) => !item.pluginKey || !hidden.includes(item.id))
  // Top layout: a Move only steps between strip tabs; the tab itself is moved within every shown tab.
  const strip = stripItemIds ? shown.filter((item) => stripItemIds.has(item.id)) : shown
  const index = strip.findIndex((item) => item.id === itemId)
  const shownIndex = shown.findIndex((item) => item.id === itemId)
  // A tab under More has no strip neighbour to move past, so its Move items are not offered.
  const showMoves = !stripItemIds || index !== -1
  const selected = items.find((item) => item.id === itemId)
  const selectTab = appStoreActions.setRightSidebarTab
  const move = (offset: number): void => {
    const neighbour = strip[index + offset]
    if (!itemId || index === -1 || !neighbour) {
      return
    }
    const ids = moveStripActivity(
      shown.map((item) => item.id),
      new Set(strip.map((item) => item.id)),
      itemId,
      neighbour.id
    )
    if (!ids) {
      return
    }
    const next = reorderActivityOrders({ order, botOrder }, isBotPage, ids)
    if (isBotPage) {
      setBotOrder(next.botOrder)
    } else {
      setOrder(next.order)
    }
  }
  const [disabling, setDisabling] = useState(false)
  const hidTrigger = useRef(false)
  const canHide = Boolean(selected?.pluginKey && !hidden.includes(selected.id))
  const keptOrder = order.filter(isPluginPageArrangementId)
  const keptHidden = hidden.filter(isPluginPageArrangementId)
  // Plugin-page ids share these lists and survive reset, so only right-sidebar entries enable Reset.
  const canReset =
    keptOrder.length !== order.length || botOrder.length > 0 || keptHidden.length !== hidden.length
  return (
    <ContextMenuContent
      data-activity-bar-menu=""
      onCloseAutoFocus={(event) => {
        if (hidTrigger.current) {
          event.preventDefault()
          hidTrigger.current = false
        }
      }}
    >
      {selected && (showMoves || canHide) && (
        <>
          {showMoves && (
            <>
              <ContextMenuItem disabled={index <= 0} onSelect={() => move(-1)}>
                {currentPosition === 'top'
                  ? t('activityBar.moveLeft', 'Move left')
                  : t('activityBar.moveUp', 'Move up')}
              </ContextMenuItem>
              <ContextMenuItem
                disabled={index === -1 || index === strip.length - 1}
                onSelect={() => move(1)}
              >
                {currentPosition === 'top'
                  ? t('activityBar.moveRight', 'Move right')
                  : t('activityBar.moveDown', 'Move down')}
              </ContextMenuItem>
            </>
          )}
          {selected && canHide && (
            <ContextMenuItem
              onSelect={() => {
                hidTrigger.current = true
                const neighbour = shown[shownIndex + 1] ?? shown[shownIndex - 1]
                if (activeTab === selected.id && neighbour) {
                  selectTab(neighbour.id)
                }
                setHidden([...hidden, selected.id])
                scheduleActivityBarFocusHandoff(neighbour?.id)
              }}
            >
              {t('activityBar.hide', 'Hide')}
            </ContextMenuItem>
          )}
          <ContextMenuSeparator />
        </>
      )}
      {items
        .filter((item) => item.pluginKey && hidden.includes(item.id))
        .map((item) => (
          <ContextMenuItem
            key={item.id}
            onSelect={() => setHidden(hidden.filter((id) => id !== item.id))}
          >
            {t('activityBar.show', 'Show {{name}}', { name: item.accessibleTitle ?? item.title })}
          </ContextMenuItem>
        ))}
      <ContextMenuItem
        disabled={!canReset}
        onSelect={() => {
          if (keptOrder.length !== order.length) {
            setOrder(keptOrder)
          }
          if (botOrder.length > 0) {
            setBotOrder([])
          }
          if (keptHidden.length !== hidden.length) {
            setHidden(keptHidden)
          }
        }}
      >
        {t('activityBar.reset', 'Reset tab order')}
      </ContextMenuItem>
      <ContextMenuSeparator />
      {pluginKey && typeof window.api?.plugins?.setEnabled === 'function' && (
        <>
          <ContextMenuItem
            disabled={disabling}
            onSelect={() => void disableActivityBarPlugin(pluginKey, t, setDisabling)}
          >
            <Power className="size-4" />
            {t('auto.components.right.sidebar.activityBar.disablePlugin', 'Disable Plugin')}
          </ContextMenuItem>
          <ContextMenuSeparator />
        </>
      )}
      <ContextMenuLabel>
        {t('auto.components.right.sidebar.index.864111caa2', 'Activity Bar Position')}
      </ContextMenuLabel>
      <ContextMenuRadioGroup
        value={currentPosition}
        onValueChange={(position) => {
          if (position !== 'top' && position !== 'side') {
            return
          }
          onChangePosition(position)
          if (position !== currentPosition) {
            track('activity_bar_position_changed', { position })
          }
        }}
      >
        <ContextMenuRadioItem value="top">
          {t('auto.components.right.sidebar.index.7b415c39e9', 'Top')}
        </ContextMenuRadioItem>
        <ContextMenuRadioItem value="side">
          {t('auto.components.right.sidebar.index.70893f017b', 'Side')}
        </ContextMenuRadioItem>
      </ContextMenuRadioGroup>
    </ContextMenuContent>
  )
}
