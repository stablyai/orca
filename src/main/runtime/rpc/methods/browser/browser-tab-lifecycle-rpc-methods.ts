import { notShared } from '../../core'
import { isAgentRpcCaller } from '../../callers/rpc-caller-identity'
import { defineLayoutWriteMethod } from '../../layout-write-method'
import { selectsInList } from '../../../../bots/team-share/teammate-rules'
import { callerTabId } from '../../../session-tabs/layout/caller-tab-folder'
import { TabClose } from '../../../../../shared/rpc-contract/browser/browser-params'
import {
  BrowserOpenUrlParams,
  BrowserTabCreateParams
} from '../../../../../shared/rpc-contract/browser/browser-tab-create-params'

export const BROWSER_TAB_LIFECYCLE_METHODS = [
  defineLayoutWriteMethod({
    name: 'browser.tabCreate',
    ...notShared('workspace'),
    params: BrowserTabCreateParams,
    handler: async (
      params,
      { runtime, caller, pairedDeviceId, clientKind, signal, callerScope }
    ) => {
      // A pane key or session id names a caller only on its own host.
      const openedFromTabId = pairedDeviceId
        ? params.openedFromTabId
        : callerTabId(runtime, { sessionId: params.callerSessionId, paneKey: params.callerPaneKey })
      return runtime.browserTabCreate(params, {
        ...(pairedDeviceId ? { pairedDeviceId } : {}),
        clientKind,
        ...(pairedDeviceId && isAgentRpcCaller(caller) ? { agent: true as const } : {}),
        signal,
        selectsHostList: selectsInList(callerScope, 'host'),
        ...(openedFromTabId ? { openedFromTabId } : {})
      })
    }
  }),
  defineLayoutWriteMethod({
    name: 'browser.openUrl',
    ...notShared('workspace'),
    params: BrowserOpenUrlParams,
    handler: async (params, { runtime, signal }) =>
      runtime.browserOpenUrlOnClient(params, { signal })
  }),
  defineLayoutWriteMethod({
    name: 'browser.tabClose',
    ...notShared('workspace'),
    params: TabClose,
    handler: async (params, { runtime }) => {
      const closed = await runtime.browserTabClose(params)
      // A served page's close is applied through a tracked write; the reply waits for it.

      await runtime.serveBrowserTabs.closesSettled()

      return closed
    }
  })
]
