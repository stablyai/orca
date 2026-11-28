import { notShared, defineMethod } from '../../core'
import {
  BrowserOpenUrlParams,
  BrowserTabCreateParams
} from '../../../../../shared/rpc-contract/browser/browser-tab-create-params'

// Opening a browser tab. A teammate's never comes here: it is filed into their own list
// (`TEAMMATE_BROWSER_METHODS`).
export const BROWSER_TAB_CREATE_METHODS = [
  defineMethod({
    name: 'browser.tabCreate',
    ...notShared('workspace'),
    params: BrowserTabCreateParams,
    handler: async (params, { runtime, pairedDeviceId, clientKind, signal }) =>
      runtime.browserTabCreate(params, { pairedDeviceId, clientKind, signal })
  }),
  defineMethod({
    name: 'browser.openUrl',
    ...notShared('workspace'),
    params: BrowserOpenUrlParams,
    handler: async (params, { runtime, signal }) =>
      runtime.browserOpenUrlOnClient(params, { signal })
  })
]
