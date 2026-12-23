import { defineMethod } from '../../core'
import type { PluginViewDesktop } from '../../../../plugins/view/plugin-view-desktop'
import {
  PluginOpenParams,
  PluginShotChromeParams,
  PluginShotEditorParams,
  PluginShotParams,
  PluginShotReplayParams
} from '../../../../../shared/rpc-contract/plugins/plugins-params'

import { resolvePluginViewForRpc, setPluginViewForRpc } from './plugin-rpc-slots'

export { setPluginViewForRpc }

async function requirePluginView(): Promise<PluginViewDesktop> {
  const view = await resolvePluginViewForRpc()
  if (!view) {
    throw new Error('Showing plugin panels is only available in the Orca desktop app')
  }
  return view
}

export const PLUGIN_VIEW_METHODS = [
  defineMethod({
    // Renderer state only: the window is never shown, raised or focused.
    name: 'plugins.open',
    permission: 'host-admin',
    share: 'not-shared',
    params: PluginOpenParams,
    handler: async (params) => (await requirePluginView()).open(params)
  }),
  defineMethod({
    name: 'plugins.shot',
    permission: 'host-admin',
    share: 'not-shared',
    params: PluginShotParams,
    handler: async (params, ctx) => (await requirePluginView()).shot(params, ctx.signal)
  }),
  defineMethod({
    name: 'plugins.shotEditor',
    permission: 'host-admin',
    share: 'not-shared',
    params: PluginShotEditorParams,
    handler: async (params, ctx) => (await requirePluginView()).shotEditor(params, ctx.signal)
  }),
  defineMethod({
    name: 'plugins.shotChrome',
    permission: 'host-admin',
    share: 'not-shared',
    params: PluginShotChromeParams,
    handler: async (params, ctx) => (await requirePluginView()).shotChrome(params, ctx.signal)
  }),
  defineMethod({
    // Never opens the plugin's panel or reaches its guest or worker; see plugin-view-replay-shot.
    name: 'plugins.shotReplay',
    permission: 'host-admin',
    share: 'not-shared',
    params: PluginShotReplayParams,
    handler: async (params, ctx) => (await requirePluginView()).shotReplay(params, ctx.signal)
  })
]
