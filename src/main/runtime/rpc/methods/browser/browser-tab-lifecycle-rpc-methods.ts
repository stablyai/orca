import { randomUUID } from 'node:crypto'
import { BrowserError } from '../../../../browser/browser-error'
import { notShared, type RpcContext } from '../../core'
import { isHostOwnPhone } from '../../callers/host-own-phone'
import { isAgentRpcCaller } from '../../callers/rpc-caller-identity'
import { defineLayoutWriteMethod } from '../../layout-write-method'
import { selectsInList } from '../../../../bots/team-share/teammate-rules'
import { TabClose } from '../../../../../shared/rpc-contract/browser/browser-params'
import {
  BrowserOpenUrlParams,
  BrowserTabCreateParams
} from '../../../../../shared/rpc-contract/browser/browser-tab-create-params'

function directPhoneHomePage(context: RpcContext): string | undefined {
  const { caller, callerScope, pairedDeviceId } = context
  if (
    callerScope?.kind !== 'mobile' ||
    callerScope.delegated ||
    !isHostOwnPhone(context) ||
    caller?.kind !== 'paired-device' ||
    caller.agent ||
    caller.deviceId !== pairedDeviceId ||
    context.runtime.parts.host.servesWithoutWindow()
  ) {
    return undefined
  }
  return context.runtime.parts.commands.clientUi.readBrowserHomePage()
}

export const BROWSER_TAB_LIFECYCLE_METHODS = [
  defineLayoutWriteMethod({
    name: 'browser.tabCreate',
    ...notShared('workspace'),
    callers: {
      phone: 'execution-host',
      teammate: { class: 'scoped', hostWindow: 'clientPlacement' }
    },
    params: BrowserTabCreateParams,
    handler: async ({ useHomePage, ...params }, context) => {
      const { runtime, caller, pairedDeviceId, clientKind, signal, callerScope } = context
      if (params.ephemeral) {
        if (params.url !== undefined || useHomePage || params.page || params.browserTabId) {
          throw new BrowserError('invalid_argument', 'An ephemeral preview needs a new blank tab.')
        }
        params.page = `ephemeral-${randomUUID()}`
      }
      const homePage =
        useHomePage && params.url === 'about:blank' && !params.placement
          ? directPhoneHomePage(context)
          : undefined
      const tab = await runtime.browserTabCreate(homePage ? { ...params, url: homePage } : params, {
        ...(pairedDeviceId ? { pairedDeviceId } : {}),
        clientKind,
        ...(pairedDeviceId && isAgentRpcCaller(caller) ? { agent: true as const } : {}),
        signal,
        selectsHostList: selectsInList(callerScope, 'host')
      })
      return homePage ? { ...tab, homePageUsed: true } : tab
    }
  }),
  defineLayoutWriteMethod({
    name: 'browser.openUrl',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BrowserOpenUrlParams,
    handler: async (params, { runtime, signal }) =>
      runtime.browserOpenUrlOnClient(params, { signal })
  }),
  defineLayoutWriteMethod({
    name: 'browser.tabClose',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' } },
    params: TabClose,
    handler: async (params, { runtime }) => {
      const closed = await runtime.browserTabClose(params)
      // A served page's close is applied through a tracked write; the reply waits for it.

      await runtime.parts.browser.serveBrowserTabs.closesSettled()

      return closed
    }
  })
]
