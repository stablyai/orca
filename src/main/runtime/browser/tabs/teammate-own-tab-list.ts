// A teammate's `ownList` browser methods (`TEAMMATE_BROWSER_METHODS`), answered here alone from their
// own list in their agent's Home (`browserTabListOf`): it holds only pages on their computers, which no
// engine or window holds, so no answer reaches either. A list that cannot be resolved answers empty,
// never the owner's. Selection moves as a paired computer's does on a server's list.
import { z } from 'zod'
import type { RpcMethod, RpcStreamingMethod } from '../../rpc/core'
import { isStreamingMethod } from '../../rpc/core'
import { activeRpcBrowserPagePicker } from '../../../browser/agent-browser/session-routing/person-pick-hold'
import { BrowserError } from '../../../browser/browser-error'
import type { BrowserTabListResult } from '../../../../shared/browser/runtime/runtime-browser-contracts'
import { getRuntimeBrowserPageRegistry } from '../client-pages/runtime-browser-page-registry'
import type { ClientPageList } from '../client-pages/runtime-browser-client-page'
import { readBrowserTabAnnotations } from './browser-tab-annotations'
import { publishSwitchedBrowserSessionTab } from './browser-tab-create-publication'

type OwnListHost = WeakKey & {
  /** The list's rows, as this host renders client pages (`RuntimeBrowserCommands`). */
  browserOwnListTabs(list: string): Promise<BrowserTabListResult>
  notifyBrowserPageList(page: ClientPageList): void
}
type Tab = BrowserTabListResult['tabs'][number]

const Target = z.looseObject({ page: z.string().optional(), index: z.number().optional() })

async function listed(host: OwnListHost, list: string | null): Promise<readonly Tab[]> {
  return list === null ? [] : (await host.browserOwnListTabs(list)).tabs
}

async function current(host: OwnListHost, list: string | null): Promise<Tab> {
  const tab = (await listed(host, list)).find((candidate) => candidate.active)
  if (!tab) {
    throw new BrowserError('browser_no_tab', 'No browser tab open in this worktree')
  }
  return tab
}

async function named(host: OwnListHost, list: string | null, params: unknown): Promise<Tab> {
  const { page } = Target.parse(params)
  const tab = (await listed(host, list)).find((candidate) => candidate.browserPageId === page)
  if (!tab) {
    throw new BrowserError('browser_tab_not_found', `Browser page ${page} was not found`)
  }
  return tab
}

const OWN_LIST_METHODS: Readonly<
  Record<string, (host: OwnListHost, list: string | null, params: unknown) => Promise<unknown>>
> = {
  'browser.tabList': async (host, list) => ({ tabs: await listed(host, list) }),
  'browser.tabCurrent': async (host, list) => ({ tab: await current(host, list) }),
  'browser.tabShow': async (host, list, params) => ({ tab: await named(host, list, params) }),
  'browser.tabProfileShow': async (host, list, params) => {
    const tab = await named(host, list, params)
    return {
      browserPageId: tab.browserPageId,
      worktreeId: tab.worktreeId ?? null,
      profileId: tab.profileId ?? null,
      profileLabel: tab.profileLabel ?? null
    }
  },
  'browser.tabAnnotations': async (host, list, params) =>
    readBrowserTabAnnotations(
      { getRuntimeBrowserPageRegistry: () => getRuntimeBrowserPageRegistry(host) },
      Target.parse(params).page ? await named(host, list, params) : await current(host, list)
    ),
  'browser.tabSwitch': async (host, list, params) => {
    const { page, index } = Target.parse(params)
    const tabs = await listed(host, list)
    const switched = page ? tabs.findIndex((tab) => tab.browserPageId === page) : (index ?? -1)
    const registry = getRuntimeBrowserPageRegistry(host)
    const target = tabs[switched] ? registry.getPage(tabs[switched].browserPageId) : undefined
    if (!target) {
      const label = page ? `Browser page ${page}` : `Tab index ${index}`
      throw new BrowserError(
        'browser_tab_not_found',
        `${label} out of range (0-${tabs.length - 1})`
      )
    }
    registry.activatePage(target.browserPageId, target.placement, activeRpcBrowserPagePicker())
    await publishSwitchedBrowserSessionTab(
      {
        getAgentBrowserBridge: () => null,
        getRuntimeBrowserPageRegistry: () => registry,
        notifyBrowserPageList: (changed) => host.notifyBrowserPageList(changed)
      },
      {
        placementKind: 'client',
        browserPageId: target.browserPageId,
        worktreeId: target.workspaceId
      }
    )
    return { switched, browserPageId: target.browserPageId }
  }
}

/** An `ownList` method as a teammate runs it: answered from their own list `list` alone, or from an
 *  empty one when it could not be resolved (null). */
export function withOwnTabList<M extends RpcMethod | RpcStreamingMethod>(
  method: M,
  host: OwnListHost,
  list: string | null
): M {
  const answer = OWN_LIST_METHODS[method.name]
  if (isStreamingMethod(method)) {
    return method
  }
  const handler: RpcMethod['handler'] = (params) =>
    answer
      ? answer(host, list, params)
      : Promise.reject(new BrowserError('browser_tab_not_found', 'Not in this list'))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only a unary method's handler is replaced, with one of the same signature.
  return { ...method, handler } as M
}

/** The `ownList` methods this module answers, for the method table's census. */
export const OWN_LIST_ANSWERED: ReadonlySet<string> = new Set(Object.keys(OWN_LIST_METHODS))
