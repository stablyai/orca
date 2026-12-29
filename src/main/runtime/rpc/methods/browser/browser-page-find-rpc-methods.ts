import { defineMethod } from '../../core'
import { BrowserTarget } from '#shared/rpc-contract/rpc-param-primitives'
import { FindInPage } from '#shared/rpc-contract/browser/browser-core-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

// Chromium find in page; browser.find is the element locator.
export const BROWSER_PAGE_FIND_METHODS = [
  defineMethod({
    name: 'browser.findInPage',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' } },
    params: FindInPage,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['browser.findInPage']> =>
      runtime.browserFindInPage(params)
  }),
  defineMethod({
    name: 'browser.stopFindInPage',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' } },
    params: BrowserTarget,
    handler: async (params, { runtime }) => runtime.browserStopFindInPage(params)
  })
]
