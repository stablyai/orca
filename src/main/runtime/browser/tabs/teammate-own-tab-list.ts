// A teammate's `ownList` browser methods (`TEAMMATE_BROWSER_METHODS`), answered here alone from their
// own list in their agent's Home (`CallerTabLists.browserListOf`): it holds only pages on their computers, which no
// engine or window holds, so no answer reaches either. A list that cannot be resolved answers empty,
// never the owner's. Selection moves as a paired computer's does on a server's list.
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { RpcContext, RpcMethod, RpcStreamingMethod } from '../../rpc/core'
import { isStreamingMethod } from '../../rpc/core'
import { activeRpcBrowserPagePicker } from '../../../browser/agent-browser/session-routing/person-pick-hold'
import { BrowserError } from '../../../browser/browser-error'
import type { BrowserTabListResult } from '#shared/browser/runtime/runtime-browser-contracts'
import { getRuntimeBrowserPageRegistry } from '../client-pages/runtime-browser-page-registry'
import type { ClientPageList } from '../client-pages/runtime-browser-client-page'
import { readBrowserTabAnnotations } from './browser-tab-annotations'
import { publishSwitchedBrowserSessionTab } from './browser-tab-create-publication'
import { BrowserTabCreateParams as BrowserTabCreateSchema } from '#shared/rpc-contract/browser/browser-tab-create-params'
import type { RuntimeKey } from '../../construction/runtime-key'
import type { RuntimeBrowserPart } from '../runtime-browser-part'
import { assertClientOpenableUrl } from '../client-pages/browser-client-page-opening'

type OwnListHost = RuntimeKey & {
  parts: { browser: Pick<RuntimeBrowserPart, 'hostLeases'> }
  /** The list's rows, as this host renders client pages (`RuntimeBrowserCommands`). */
  browserOwnListTabs(list: string): Promise<BrowserTabListResult>
  notifyBrowserPageList(page: ClientPageList): void
  createOwnListBrowserTab(
    params: BrowserTabCreateParams,
    caller: { pairedDeviceId?: string; clientKind?: 'mobile' | 'runtime'; signal?: AbortSignal },
    list: string
  ): Promise<{ browserPageId: string }>
}
type BrowserTabCreateParams = z.infer<typeof BrowserTabCreateSchema>
type Tab = BrowserTabListResult['tabs'][number]

const Target = lazyZodSchema(() =>
  z.looseObject({ page: z.string().optional(), index: z.number().optional() })
)
const ProfileTarget = lazyZodSchema(() =>
  z.looseObject({ page: z.string(), profileId: z.string() })
)
const OpenUrl = lazyZodSchema(() => z.looseObject({ url: z.string() }))

/** The list a page is filed into; an unresolved one opens nothing, never into the owner's. */
function requireList(list: string | null): string {
  if (list === null) {
    throw new BrowserError('browser_tab_not_found', 'No tab list of yours was found here')
  }
  return list
}

function callerOf(context: RpcContext) {
  return {
    pairedDeviceId: context.pairedDeviceId,
    clientKind: context.clientKind,
    signal: context.signal
  }
}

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
  Record<
    string,
    (
      host: OwnListHost,
      list: string | null,
      params: unknown,
      context: RpcContext
    ) => Promise<unknown>
  >
> = {
  'browser.tabCreate': async (host, list, params, context) =>
    host.createOwnListBrowserTab(
      BrowserTabCreateSchema.parse(params),
      callerOf(context),
      requireList(list)
    ),
  // Opens on their own computer, as their client-placed create does.
  'browser.openUrl': async (host, list, params, context) => {
    const { url } = OpenUrl.parse(params)
    assertClientOpenableUrl(url)
    const lease = context.pairedDeviceId
      ? host.parts.browser.hostLeases.select(undefined, [], {
          ofDevice: context.pairedDeviceId
        })
      : undefined
    if (!lease) {
      throw new BrowserError('browser_host_unavailable', 'This computer is not hosting pages')
    }
    return host.createOwnListBrowserTab(
      {
        url,
        activate: true,
        navigation: 'caller',
        placement: { kind: 'client', browserHostClientId: lease.browserHostClientId }
      },
      callerOf(context),
      requireList(list)
    )
  },
  // The copy opens beside its page, in the same list: a create of its URL in the other profile.
  'browser.tabProfileClone': async (host, list, params, context) => {
    const { page, profileId } = ProfileTarget.parse(params)
    await named(host, list, { page })
    const source = getRuntimeBrowserPageRegistry(host).getPage(page)
    if (!source) {
      throw new BrowserError('browser_tab_not_found', `Browser page ${page} was not found`)
    }
    const { browserPageId } = await host.createOwnListBrowserTab(
      {
        url: source.url,
        activate: false,
        profileId,
        placement: { kind: 'client', browserHostClientId: source.placement.browserHostClientId }
      },
      callerOf(context),
      requireList(list)
    )
    const tab = await named(host, list, { page: browserPageId })
    return {
      sourceBrowserPageId: page,
      browserPageId,
      profileId: tab.profileId ?? profileId,
      profileLabel: tab.profileLabel ?? null
    }
  },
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
  const handler: RpcMethod['handler'] = (params, context) =>
    answer
      ? answer(host, list, params, context)
      : Promise.reject(new BrowserError('browser_tab_not_found', 'Not in this list'))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only a unary method's handler is replaced, with one of the same signature.
  return { ...method, handler } as M
}

/** The `ownList` methods this module answers, for the method table's census. */
export const OWN_LIST_ANSWERED: ReadonlySet<string> = new Set(Object.keys(OWN_LIST_METHODS))
