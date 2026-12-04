import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { isAgentRpcCaller } from '../../callers/rpc-caller-identity'
import { defineLayoutWriteMethod } from '../../layout-write-method'
import { TabClose } from '../../../../../shared/rpc-contract/browser/browser-params'
import {
  BrowserOpenUrlParams,
  BrowserTabCreateParams
} from '../../../../../shared/rpc-contract/browser/browser-tab-create-params'

export const BROWSER_TAB_LIFECYCLE_METHODS = [
  defineLayoutWriteMethod({
    name: 'browser.tabCreate',
    permission: 'workspace',
    params: BrowserTabCreateParams,
    handler: async (params, { runtime, caller, pairedDeviceId, clientKind, signal }) =>
      pairedDeviceId
        ? runtime.browserTabCreate(params, {
            pairedDeviceId,
            clientKind,
            ...(isAgentRpcCaller(caller) ? { agent: true as const } : {}),
            signal
          })
        : runtime.browserTabCreate(params, { clientKind, signal })
  }),
  defineLayoutWriteMethod({
    name: 'browser.openUrl',
    permission: 'workspace',
    params: BrowserOpenUrlParams,
    handler: async (params, { runtime, signal }) =>
      runtime.browserOpenUrlOnClient(params, { signal })
  }),
  defineLayoutWriteMethod({
    name: 'browser.tabClose',
    permission: 'workspace',
    params: TabClose,
    handler: async (params, { runtime }) => {
      const closed = await runtime.browserTabClose(params)
      // A served page's close is applied through a tracked write; the reply waits for it.
      if (ORCA_LAYOUT_OWNER_IS_MAIN) {
        await runtime.serveBrowserTabs.closesSettled()
      }
      return closed
    }
  })
]
