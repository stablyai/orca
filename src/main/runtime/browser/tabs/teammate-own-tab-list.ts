// A teammate's tab commands in their own list in their agent's Home (`browserTabListOf`), answered
// here alone: the list holds only pages on their computers, which no engine or window holds, so no
// answer reaches either. Selection moves as a paired computer's does on a server's list; an empty list
// answers as an empty paired one.
import { z } from 'zod'
import type { RpcMethod, RpcStreamingMethod } from '../../rpc/core'
import { isStreamingMethod } from '../../rpc/core'
import { activeRpcBrowserPagePicker } from '../../../browser/agent-browser/session-routing/person-pick-hold'
import { BrowserError } from '../../../browser/browser-error'
import { getRuntimeBrowserPageRegistry } from '../client-pages/runtime-browser-page-registry'
import type { ClientPageList } from '../client-pages/runtime-browser-client-page'
import { clientPageTab } from './browser-tab-catalog'
import { readBrowserTabAnnotations } from './browser-tab-annotations'
import { publishSwitchedBrowserSessionTab } from './browser-tab-create-publication'

type OwnListHost = WeakKey & { notifyBrowserPageList(page: ClientPageList): void }

const Target = z.looseObject({ page: z.string().optional(), index: z.number().optional() })

function listed(host: OwnListHost, list: string) {
  return getRuntimeBrowserPageRegistry(host)
    .pagesOf(list)
    .map((page, index) => ({ page, tab: { ...clientPageTab(page), index } }))
}

function current(host: OwnListHost, list: string) {
  const selected = listed(host, list).find(({ tab }) => tab.active)
  if (!selected) {
    throw new BrowserError('browser_no_tab', 'No browser tab open in this worktree')
  }
  return selected.tab
}

function named(host: OwnListHost, list: string, page: string) {
  const found = listed(host, list).find(({ tab }) => tab.browserPageId === page)
  if (!found) {
    throw new BrowserError('browser_tab_not_found', `Browser page ${page} was not found`)
  }
  return found.tab
}

const OWN_LIST_METHODS: Readonly<
  Record<string, (host: OwnListHost, list: string, params: unknown) => Promise<unknown>>
> = {
  'browser.tabList': async (host, list) => ({ tabs: listed(host, list).map(({ tab }) => tab) }),
  'browser.tabCurrent': async (host, list) => ({ tab: current(host, list) }),
  'browser.tabAnnotations': async (host, list, params) => {
    const { page } = Target.parse(params)
    const registry = getRuntimeBrowserPageRegistry(host)
    return readBrowserTabAnnotations(
      { getRuntimeBrowserPageRegistry: () => registry },
      page ? named(host, list, page) : current(host, list)
    )
  },
  'browser.tabSwitch': async (host, list, params) => {
    const { page, index } = Target.parse(params)
    const tabs = listed(host, list)
    const switched = page ? tabs.findIndex(({ tab }) => tab.browserPageId === page) : (index ?? -1)
    const target = tabs[switched]?.page
    if (!target) {
      const label = page ? `Browser page ${page}` : `Tab index ${index}`
      throw new BrowserError(
        'browser_tab_not_found',
        `${label} out of range (0-${tabs.length - 1})`
      )
    }
    const registry = getRuntimeBrowserPageRegistry(host)
    registry.activatePage(target.browserPageId, target.placement, activeRpcBrowserPagePicker())
    await publishSwitchedBrowserSessionTab(
      {
        getAgentBrowserBridge: () => null,
        getRuntimeBrowserPageRegistry: () => registry,
        notifyBrowserPageList: (changed) => host.notifyBrowserPageList(changed)
      },
      { placementKind: 'client', browserPageId: target.browserPageId, worktreeId: list }
    )
    return { switched, browserPageId: target.browserPageId }
  }
}

/** The method as a caller whose call lands in their own list `list` runs it: a tab command is
 *  answered from that list alone; every other method runs as it is. */
export function withOwnTabList<M extends RpcMethod | RpcStreamingMethod>(
  method: M,
  host: OwnListHost,
  list: string
): M {
  const answer = OWN_LIST_METHODS[method.name]
  if (!answer || isStreamingMethod(method)) {
    return method
  }
  const handler: RpcMethod['handler'] = (params) => answer(host, list, params)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only a unary method's handler is replaced, with one of the same signature.
  return { ...method, handler } as M
}
