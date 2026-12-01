import { notShared, defineMethod } from '../../core'
import { selectsInList } from '../../../../bots/team-share/teammate-rules'
import {
  BrowserOpenUrlParams,
  BrowserTabCreateParams
} from '../../../../../shared/rpc-contract/browser/browser-tab-create-params'

// Opening a browser tab. A teammate's in their own list is filed there (`TEAMMATE_BROWSER_METHODS`);
// in a shared list it comes here, and leaves the host's active page as it was.
export const BROWSER_TAB_CREATE_METHODS = [
  defineMethod({
    name: 'browser.tabCreate',
    ...notShared('workspace'),
    params: BrowserTabCreateParams,
    handler: async (params, { runtime, pairedDeviceId, clientKind, signal, callerScope }) =>
      runtime.browserTabCreate(params, {
        pairedDeviceId,
        clientKind,
        signal,
        selectsHostList: selectsInList(callerScope, 'host')
      })
  }),
  defineMethod({
    name: 'browser.openUrl',
    ...notShared('workspace'),
    params: BrowserOpenUrlParams,
    handler: async (params, { runtime, signal }) =>
      runtime.browserOpenUrlOnClient(params, { signal })
  })
]
