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

const NOT_SHOWN_MESSAGE =
  'Orca is not showing this page; show it with `orca plugin open`, then run this again'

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
  const shown =
    useAppStore.getState().activeView === 'plugins' &&
    usePluginPageRoute.getState().tabKey === tabKey
  // A capture never changes the view: a person may be working in it, or have unsaved settings.
  if (capture && !shown) {
    return Promise.resolve({
      requestId,
      ok: false,
      code: PLUGIN_VIEW_NOT_SHOWN_CODE,
      message: NOT_SHOWN_MESSAGE
    })
  }
  if (!shown) {
    showPluginPage(tabKey)
  }
  return capture
    ? capturePanel(requestId, tabKey, capture)
    : Promise.resolve({ requestId, ok: true })
}
