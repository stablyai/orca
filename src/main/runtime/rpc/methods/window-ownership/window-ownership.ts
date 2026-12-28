import {
  WindowClaimParams,
  WindowDestinationsParams,
  WindowFocusParams,
  WindowMoveTabsParams,
  WindowReleaseParams
} from '../../../../../shared/rpc-contract/window-ownership/window-ownership-params'
import { parseRoutableExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { parseWindowClaim } from '../../../../../shared/window-ownership/window-claims'
import type { ClaimCause } from '../../../../../shared/window-ownership/window-ownership-contracts'
import { defineMethod, type RpcContext } from '../../core'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

function assertLocalCaller(ctx: Pick<RpcContext, 'pairedDeviceId'>): void {
  if (ctx.pairedDeviceId !== undefined) {
    throw new Error('Window ownership RPCs are restricted to local callers')
  }
}

/** A window sends for its user; a caller without one is the CLI or an agent. */
function causeOf(ctx: Pick<RpcContext, 'windowKey'>): ClaimCause {
  return ctx.windowKey ? 'user' : 'agent'
}

export const WINDOW_OWNERSHIP_METHODS = [
  defineMethod({
    name: 'window.list',
    permission: 'desktop-control',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (_params, ctx): Promise<RpcResultByMethod['window.list']> => {
      assertLocalCaller(ctx)
      return ctx.runtime.parts.window.windowOwnership.listWindows()
    }
  }),
  defineMethod({
    name: 'window.destinations',
    permission: 'desktop-control',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WindowDestinationsParams,
    handler: async (params, ctx) => {
      assertLocalCaller(ctx)
      return ctx.runtime.parts.window.windowOwnership.listMoveDestinations(params.item)
    }
  }),
  defineMethod({
    name: 'window.claim',
    permission: 'desktop-control',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WindowClaimParams,
    handler: async (params, ctx): Promise<RpcResultByMethod['window.claim']> => {
      assertLocalCaller(ctx)
      const cause = params.cause ?? causeOf(ctx)
      const opts = {
        cause,
        ...(params.dropPoint ? { dropPoint: params.dropPoint } : {}),
        ...(params.select !== undefined ? { select: params.select } : {}),
        ...(params.sourceWindowKey ? { sourceWindowKey: params.sourceWindowKey } : {})
      }
      if ('items' in params) {
        const parsedItems = params.items
          .map((entry) => parseWindowClaim(entry))
          .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
        if (parsedItems.length !== params.items.length) {
          return { ok: false as const, code: 'item_not_found' as const }
        }
        return ctx.runtime.parts.window.windowOwnership.claimBatch(parsedItems, params.target, opts)
      }
      if (params.item.kind === 'tab') {
        const hostId = parseRoutableExecutionHostId(params.item.hostId)?.id
        return hostId
          ? ctx.runtime.parts.window.windowOwnership.groups.claimTab(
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
      return ctx.runtime.parts.window.windowOwnership.claim(parsed, params.target, opts)
    }
  }),
  defineMethod({
    name: 'window.moveTabs',
    permission: 'desktop-control',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WindowMoveTabsParams,
    handler: async (params, ctx): Promise<RpcResultByMethod['window.moveTabs']> => {
      assertLocalCaller(ctx)
      const hostId = parseRoutableExecutionHostId(params.hostId)?.id
      if (!hostId) {
        return { ok: false as const, code: 'item_not_found' as const }
      }
      return ctx.runtime.parts.window.windowOwnership.groups.moveTabs(
        { ...params, hostId },
        { cause: causeOf(ctx) }
      )
    }
  }),
  defineMethod({
    name: 'window.release',
    permission: 'desktop-control',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WindowReleaseParams,
    handler: async (params, ctx): Promise<RpcResultByMethod['window.release']> => {
      assertLocalCaller(ctx)
      const releaseOptions = {
        cause: causeOf(ctx),
        targetWindowKey: params.targetWindowKey,
        sourceWindowKey: params.sourceWindowKey,
        select: params.select
      }
      if ('items' in params) {
        const parsedItems = params.items
          .map((entry) => parseWindowClaim(entry))
          .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
        if (parsedItems.length !== params.items.length) {
          throw new Error('Invalid window claim item')
        }
        return ctx.runtime.parts.window.windowOwnership.releaseItems(parsedItems, releaseOptions)
      }
      const parsedItem = params.item ? parseWindowClaim(params.item) : undefined
      if (params.item && !parsedItem) {
        throw new Error('Invalid window claim item')
      }
      return ctx.runtime.parts.window.windowOwnership.release(
        params.windowKey,
        parsedItem ?? undefined,
        releaseOptions
      )
    }
  }),
  defineMethod({
    name: 'window.focus',
    permission: 'desktop-control',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WindowFocusParams,
    handler: async (params, ctx): Promise<RpcResultByMethod['window.focus']> => {
      assertLocalCaller(ctx)
      return {
        focused: await ctx.runtime.parts.window.windowOwnership.focusWindowOrReopenMain(
          params.windowKey
        )
      }
    }
  })
] as const
