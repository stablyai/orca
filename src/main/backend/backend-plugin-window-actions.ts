import { setPluginViewForRpc } from '../runtime/rpc/methods/plugins/plugin-rpc-slots'
import { z } from 'zod'
import type { Store } from '../persistence/loading-store/store'
import type { PluginWindowAction } from '../plugins/plugin-desktop-snapshot'
import {
  grantedHosts,
  rememberHost
} from '../plugins/panels/desktop-actions/plugin-external-host-grants'
import {
  PluginHostCallError,
  type PluginHostCallScope
} from '../plugins/workers/host-api/plugin-host-call-scope'
import type { PluginDesktopFrameServices } from '../plugins/workers/host-api/plugin-host-method-bindings'
import type { PluginStartupHost } from '../startup/plugin-startup/main-process-plugins'
import type { PluginDesktopCall } from './backend-plugin-desktop'

function caller(scope: PluginHostCallScope): number {
  if (scope.callerWebContentsId === undefined) {
    throw new PluginHostCallError('unavailable', 'the window that made this call is gone')
  }
  return scope.callerWebContentsId
}

export async function createPluginWindowActions(
  call: PluginDesktopCall,
  store: Store,
  userDataPath: string
) {
  const [
    { setPluginHostRendererRequest },
    { pluginHostWindowKey },
    { pluginViewReplySchema },
    { createDesktopPluginPairedRuntimeHosts },
    { setPluginPairedRuntimeHosts },
    { createDesktopPluginWslHosts },
    { setPluginWslHosts }
  ] = await Promise.all([
    import('../plugins/view/plugin-host-renderer-actions'),
    import('../plugins/view/plugin-host-window-key'),
    import('../plugins/view/plugin-view-reply-schema'),
    import('../plugins/runtime/plugin-paired-runtime-desktop-hosts'),
    import('../plugins/workers/host-api/plugin-paired-runtime-hosts'),
    import('../plugins/runtime/plugin-desktop-wsl-hosts'),
    import('../plugins/workers/host-api/plugin-wsl-hosts')
  ])
  async function ask(action: PluginWindowAction, scope: PluginHostCallScope) {
    scope.assertActive()
    const reply = await call(action, scope.signal)
    scope.assertActive()
    scope.signal?.throwIfAborted()
    const failure = z
      .object({
        code: z.enum(['rate_limited', 'unavailable', 'consent_required']),
        message: z.string(),
        retryAfterMs: z.number().optional()
      })
      .safeParse(reply)
    if (failure.success) {
      const { code, message, retryAfterMs } = failure.data
      throw new PluginHostCallError(code, message, retryAfterMs)
    }
    return reply
  }
  const frames: PluginDesktopFrameServices = {
    async confirm(pluginKey, subject, scope) {
      const answer = await ask(
        { kind: 'confirm', pluginKey, subject, caller: scope.callerWebContentsId },
        scope
      )
      return z.enum(['allowed', 'cancelled', 'unavailable']).parse(answer)
    },
    async openExternal(pluginKey, url, scope) {
      const host = new URL(url).host.toLowerCase()
      const reply = await ask(
        {
          kind: 'external',
          pluginKey,
          url,
          caller: caller(scope),
          click: scope.click,
          granted: grantedHosts(store, pluginKey).includes(host)
        },
        scope
      )
      const { opened, reason, remember, log } = z
        .object({
          opened: z.boolean(),
          reason: z.enum(['cancelled', 'consent-unavailable']).optional(),
          remember: z.boolean(),
          log: z.string().optional()
        })
        .parse(reply)
      if (log) {
        scope.log?.(log)
      }
      scope.assertActive()
      if (opened && remember && rememberHost(store, pluginKey, host)) {
        await store.flushPendingAsync({ trackedOnly: true })
        scope.assertActive()
      }
      return reason ? { opened, reason } : { opened }
    },
    async saveFile(pluginKey, input, scope) {
      return z
        .boolean()
        .parse(await ask({ kind: 'save', pluginKey, caller: caller(scope), input }, scope))
    }
  }
  const bindHostViews: PluginStartupHost['bindHostViews'] = (
    service,
    runtime,
    registerRollback
  ) => {
    registerRollback(() => setPluginHostRendererRequest(null))
    registerRollback(() => setPluginViewForRpc(null))
    registerRollback(() => setPluginPairedRuntimeHosts(null))
    registerRollback(() => setPluginWslHosts(null))
    setPluginPairedRuntimeHosts(createDesktopPluginPairedRuntimeHosts(userDataPath))
    setPluginWslHosts(createDesktopPluginWslHosts(userDataPath))
    setPluginViewForRpc(async () =>
      (await import('../plugins/view/plugin-view-core')).pluginDevTools(service, call)
    )
    setPluginHostRendererRequest(async (body, pluginKey, scope, timeoutMs, signal) => {
      const key = pluginHostWindowKey(runtime, body)
      scope.assertActive()
      const activeSignal = signal ?? scope.signal
      activeSignal?.throwIfAborted()
      const reply = await call(
        {
          kind: 'view',
          pluginKey,
          key,
          body,
          ...(timeoutMs === undefined ? {} : { timeoutMs })
        },
        activeSignal
      )
      scope.assertActive()
      activeSignal?.throwIfAborted()
      return pluginViewReplySchema.parse(reply)
    })
  }
  return { frames, bindHostViews }
}
