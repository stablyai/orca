import {
  WindowClaimParams,
  WindowDestinationsParams,
  WindowFocusParams,
  WindowMoveTabsParams,
  WindowReleaseParams
} from '../../../../../shared/rpc-contract/window-ownership/window-ownership-params'
import { parseRoutableExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { parseWindowClaim } from '../../../../../shared/window-ownership/window-claims'
import { defineMethod, type RpcContext } from '../../core'

function assertLocalCaller(ctx: Pick<RpcContext, 'pairedDeviceId'>): void {
  if (ctx.pairedDeviceId !== undefined) {
    throw new Error('Window ownership RPCs are restricted to local callers')
  }
}

export const WINDOW_OWNERSHIP_METHODS = [
  defineMethod({
    name: 'window.list',
    permission: 'desktop-control',
    share: 'not-shared',
    params: null,
    handler: async (_params, ctx) => {
      assertLocalCaller(ctx)
      return ctx.runtime.windowOwnership.listWindows()
    }
  }),
  defineMethod({
    name: 'window.destinations',
    permission: 'desktop-control',
    share: 'not-shared',
    params: WindowDestinationsParams,
    handler: async (params, ctx) => {
      assertLocalCaller(ctx)
      return ctx.runtime.windowOwnership.listMoveDestinations(params.item)
    }
  }),
  defineMethod({
    name: 'window.claim',
    permission: 'desktop-control',
    share: 'not-shared',
    params: WindowClaimParams,
    handler: async (params, ctx) => {
      assertLocalCaller(ctx)
      const cause = params.cause ?? (ctx.windowKey ? 'user' : 'agent')
      const discardUnsavedBrowserPages =
        ctx.windowKey !== undefined && params.discardUnsavedBrowserPages === true
      const opts = {
        cause,
        ...(params.dropPoint ? { dropPoint: params.dropPoint } : {}),
        ...(params.select !== undefined ? { select: params.select } : {}),
        ...(discardUnsavedBrowserPages ? { discardUnsavedBrowserPages: true } : {})
      }
      if ('items' in params) {
        const parsedItems = params.items
          .map((entry) => parseWindowClaim(entry))
          .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
        if (parsedItems.length === 0) {
          return { ok: false as const, code: 'item_not_found' as const }
        }
        return ctx.runtime.windowOwnership.claimBatch(parsedItems, params.target, opts)
      }
      if (params.item.kind === 'tab') {
        const hostId = parseRoutableExecutionHostId(params.item.hostId)?.id
        return hostId
          ? ctx.runtime.windowOwnership.groups.claimTab(
              { ...params.item, hostId },
              params.target,
              opts
            )
          : { ok: false as const, code: 'item_not_found' as const }
      }
      const parsed = parseWindowClaim(params.item)
      if (!parsed) {
        return { ok: false as const, code: 'item_not_found' as const }
      }
      return ctx.runtime.windowOwnership.claim(parsed, params.target, opts)
    }
  }),
  defineMethod({
    name: 'window.moveTabs',
    permission: 'desktop-control',
    share: 'not-shared',
    params: WindowMoveTabsParams,
    handler: async (params, ctx) => {
      assertLocalCaller(ctx)
      const hostId = parseRoutableExecutionHostId(params.hostId)?.id
      if (!hostId) {
        return { ok: false as const, code: 'item_not_found' as const }
      }
      const discardUnsavedBrowserPages =
        ctx.windowKey !== undefined && params.discardUnsavedBrowserPages === true
      return ctx.runtime.windowOwnership.groups.moveTabs(
        { ...params, hostId, discardUnsavedBrowserPages },
        { cause: ctx.windowKey ? 'user' : 'agent' }
      )
    }
  }),
  defineMethod({
    name: 'window.release',
    permission: 'desktop-control',
    share: 'not-shared',
    params: WindowReleaseParams,
    handler: async (params, ctx) => {
      assertLocalCaller(ctx)
      const discardUnsavedBrowserPages =
        ctx.windowKey !== undefined && params.discardUnsavedBrowserPages === true
      if ('items' in params) {
        const parsedItems = params.items
          .map((entry) => parseWindowClaim(entry))
          .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
        if (parsedItems.length !== params.items.length) {
          throw new Error('Invalid window claim item')
        }
        const ok = await ctx.runtime.windowOwnership.releaseItems(parsedItems, {
          discardUnsavedBrowserPages
        })
        return { ok }
      }
      const parsedItem = params.item ? parseWindowClaim(params.item) : undefined
      if (params.item && !parsedItem) {
        throw new Error('Invalid window claim item')
      }
      const ok = await ctx.runtime.windowOwnership.release(
        params.windowKey,
        parsedItem ?? undefined,
        {
          discardUnsavedBrowserPages
        }
      )
      return { ok }
    }
  }),
  defineMethod({
    name: 'window.focus',
    permission: 'desktop-control',
    share: 'not-shared',
    params: WindowFocusParams,
    handler: async (params, ctx) => {
      assertLocalCaller(ctx)
      return {
        focused: await ctx.runtime.windowOwnership.focusWindowOrReopenMain(params.windowKey)
      }
    }
  })
] as const
