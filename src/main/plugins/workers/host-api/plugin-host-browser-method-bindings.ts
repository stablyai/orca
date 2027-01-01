import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { PLUGIN_HOST_API } from '#shared/plugins/workers/plugin-host-api'
import { isSameBrowserUrl } from '#shared/browser/client-hosting/browser-expected-url'
import { bind, type BoundPluginHostMethod } from './plugin-host-method-bind'
import {
  pluginHostEffect as effect,
  pluginHostRpc as rpc,
  pluginWorkspaceSelector as workspaceSelector
} from './plugin-host-runtime-call'

const api = PLUGIN_HOST_API

// The parts of each runtime answer this method reads; anything else is dropped.
const tabListAnswer = lazyZodSchema(() =>
  z.object({
    tabs: z.array(z.object({ browserPageId: z.string(), url: z.string() }))
  })
)
const tabAnswer = lazyZodSchema(() => z.object({ browserPageId: z.string() }))

// List-then-create must not interleave for one workspace, or two opens of one URL make two tabs.
const openQueues = new Map<string, Promise<void>>()

export const PLUGIN_BROWSER_ACTION_HANDLERS = {
  'browser.open': bind(api['browser.open'], async (params, ctx) => {
    const worktree = workspaceSelector(params.workspaceId)
    return runKeyedSerializedOperation(openQueues, worktree, async () => {
      const { tabs } = tabListAnswer.parse(
        await rpc(ctx.services)(
          'browser.tabList',
          { worktree },
          ctx.scope.signal ? { signal: ctx.scope.signal } : {}
        )
      )
      const existing = tabs.find((tab) => isSameBrowserUrl(tab.url, params.url))
      if (existing) {
        const switched = tabAnswer.parse(
          await effect(ctx, 'browser.tabSwitch', {
            page: existing.browserPageId,
            worktree,
            ...(params.focus ? { focus: true } : {})
          })
        )
        return { browserPageId: switched.browserPageId, reused: true }
      }
      const created = tabAnswer.parse(
        await effect(ctx, 'browser.tabCreate', {
          url: params.url,
          worktree,
          ...(params.split ? { split: params.split } : {}),
          // A plugin moves this window only: paired clients are not steered.
          ...(params.focus ? { activate: true, navigation: 'host' } : {})
        })
      )
      return { browserPageId: created.browserPageId, reused: false }
    })
  })
} satisfies Record<string, BoundPluginHostMethod>
