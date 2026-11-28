import { defineMethod } from '../../core'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { TabClose } from '../../../../../shared/rpc-contract/browser/browser-params'
import {
  BrowserOpenUrlParams,
  BrowserTabCreateParams
} from '../../../../../shared/rpc-contract/browser/browser-tab-create-params'

/** Switch point: main wrote the layout before answering, so the caller waits for that frame. */
async function withLayoutFrameSeq<T extends object>(
  runtime: { settledLayoutFrameSeq(): number },
  reply: Promise<T>
): Promise<T & { frameSeq?: number }> {
  const result = await reply
  return ORCA_LAYOUT_OWNER_IS_MAIN
    ? { ...result, frameSeq: runtime.settledLayoutFrameSeq() }
    : result
}

export const BROWSER_TAB_LIFECYCLE_METHODS = [
  defineMethod({
    name: 'browser.tabCreate',
    permission: 'workspace',
    params: BrowserTabCreateParams,
    handler: async (params, { runtime, pairedDeviceId, clientKind, signal }) =>
      withLayoutFrameSeq(
        runtime,
        pairedDeviceId
          ? runtime.browserTabCreate(params, { pairedDeviceId, clientKind, signal })
          : runtime.browserTabCreate(params, { clientKind, signal })
      )
  }),
  defineMethod({
    name: 'browser.openUrl',
    permission: 'workspace',
    params: BrowserOpenUrlParams,
    handler: async (params, { runtime, signal }) =>
      runtime.browserOpenUrlOnClient(params, { signal })
  }),
  defineMethod({
    name: 'browser.tabClose',
    permission: 'workspace',
    params: TabClose,
    handler: async (params, { runtime }) =>
      withLayoutFrameSeq(
        runtime,
        // The close is in main's layout before the reply names its frame.
        runtime.browserTabClose(params).then(async (closed) => {
          await runtime.serveBrowserTabs.closesSettled()
          return closed
        })
      )
  })
]
