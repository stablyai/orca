import {
  PLUGIN_VIEW_NOT_SHOWN_CODE,
  type PluginViewCapture,
  type PluginViewReply,
  type PluginViewRequest
} from '../../../../../shared/plugins/view/plugin-view-protocol'
import { useAppStore } from '@/store/index'
import { usePluginPanelsStore } from '@/store/plugins/catalog/plugin-contribution-catalog'
import { usePluginPageRoute } from '@/store/plugins/navigation/plugin-page-route'
import { showPluginPage } from './plugin-page-navigation'

type CapturePanel = (
  requestId: string,
  tabKey: string,
  capture: PluginViewCapture
) => Promise<PluginViewReply>

/** `orca plugin open` / `shot` of a page; null when `tabKey` is a sidebar panel. */
export function openPluginPageView(
  request: Extract<PluginViewRequest, { kind: 'open-panel' }>,
  tabKey: string,
  capturePanel: CapturePanel
): Promise<PluginViewReply> | null {
  const { plugins } = usePluginPanelsStore.getState()
  if (!plugins.some(({ panels }) => panels.some((p) => p.page && p.tabKey === tabKey))) {
    return null
  }
  const { requestId, capture } = request
  const { activeView } = useAppStore.getState()
  const shown = activeView === 'plugins' && usePluginPageRoute.getState().tabKey === tabKey
  // A capture never leaves Settings: its unsaved edits would be lost without asking.
  const message =
    capture && activeView === 'settings'
      ? 'Orca is showing Settings; close it, then run this again'
      : capture?.ifShown && !shown
        ? 'Orca is not showing this page'
        : null
  if (message) {
    return Promise.resolve({ requestId, ok: false, code: PLUGIN_VIEW_NOT_SHOWN_CODE, message })
  }
  if (!shown) {
    showPluginPage(tabKey)
  }
  return capture
    ? capturePanel(requestId, tabKey, capture)
    : Promise.resolve({ requestId, ok: true })
}
