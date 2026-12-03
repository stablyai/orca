import {
  WindowClaimParams,
  WindowDestinationsParams,
  WindowFocusParams,
  WindowReleaseParams
} from '../../../../../shared/rpc-contract/window-ownership/window-ownership-params'
import {
  MAIN_WINDOW_KEY,
  parseWindowClaim
} from '../../../../../shared/window-ownership/window-claims'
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
    params: null,
    handler: async (_params, ctx) => {
      assertLocalCaller(ctx)
      return ctx.runtime.windowOwnership.listWindows()
    }
  }),
  defineMethod({
    name: 'window.destinations',
    permission: 'desktop-control',
    params: WindowDestinationsParams,
    handler: async (params, ctx) => {
      assertLocalCaller(ctx)
      const parsed = parseWindowClaim(params.item)
      if (!parsed) {
        return {
          currentOwnerWindowKey: MAIN_WINDOW_KEY,
          canOpenInNewWindow: false,
          destinations: []
        }
      }
      return ctx.runtime.windowOwnership.listMoveDestinations(parsed)
    }
  }),
  defineMethod({
    name: 'window.claim',
    permission: 'desktop-control',
    params: WindowClaimParams,
    handler: async (params, ctx) => {
      assertLocalCaller(ctx)
      const parsed = parseWindowClaim(params.item)
      if (!parsed) {
        return { ok: false as const, code: 'item_not_found' as const }
      }
      const cause = params.cause ?? (ctx.windowKey ? 'user' : 'agent')
      return ctx.runtime.windowOwnership.claim(parsed, params.target, {
        cause,
        ...(params.select !== undefined ? { select: params.select } : {})
      })
    }
  }),
  defineMethod({
    name: 'window.release',
    permission: 'desktop-control',
    params: WindowReleaseParams,
    handler: async (params, ctx) => {
      assertLocalCaller(ctx)
      const parsedItem = params.item ? parseWindowClaim(params.item) : undefined
      if (params.item && !parsedItem) {
        throw new Error('Invalid window claim item')
      }
      await ctx.runtime.windowOwnership.release(params.windowKey, parsedItem ?? undefined)
      return { ok: true }
    }
  }),
  defineMethod({
    name: 'window.focus',
    permission: 'desktop-control',
    params: WindowFocusParams,
    handler: async (params, ctx) => {
      assertLocalCaller(ctx)
      return {
        focused: await ctx.runtime.windowOwnership.focusWindowOrReopenMain(params.windowKey)
      }
    }
  })
] as const
