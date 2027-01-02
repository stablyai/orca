import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import type { PluginService } from '../plugins/plugin-service'
import type {
  PluginDesktopAction,
  PluginDesktopSnapshot,
  PluginDesktopRequest
} from '../plugins/plugin-desktop-snapshot'

export type PluginDesktopCall = (
  action: PluginDesktopAction,
  signal?: AbortSignal
) => Promise<unknown>

export function createPluginDesktop(call: PluginDesktopCall, runtime: OrcaRuntimeService) {
  let previous: PluginDesktopSnapshot | undefined
  let imageHandler: ((request: Request) => Promise<Response>) | undefined
  const publish = (
    next: PluginDesktopSnapshot = {
      approved: [],
      blocked: [],
      runnable: [],
      commands: [],
      languages: []
    }
  ): void => {
    if (isDeepStrictEqual(next, previous)) {
      return
    }
    previous = next
    void call({ kind: 'snapshot', snapshot: next }).catch((error: unknown) => {
      if (previous === next) {
        previous = undefined
      }
      console.warn('[plugins] desktop snapshot failed:', error)
    })
  }
  return {
    publish,
    call,
    registerImageHandler(handler: (request: Request) => Promise<Response>) {
      imageHandler = handler
      return () => {
        imageHandler = undefined
      }
    },
    async clearPluginFrameStorage(pluginKey: string) {
      if ((await call({ kind: 'clear', pluginKey })) !== true) {
        throw new Error('Could not clear plugin frame storage')
      }
    },
    async preparePluginFrameGuest(pluginKey: string, surface: 'panel' | 'editor', id: string) {
      const { currentPluginFrameThemeSnapshot } =
        await import('../plugins/panels/guest-isolation/plugin-frame-theme-snapshot')
      const guest = await call({
        kind: 'prepare',
        pluginKey,
        surface,
        id,
        theme: currentPluginFrameThemeSnapshot()
      })
      return z
        .object({ partition: z.string(), url: z.string(), dev: z.literal(true).optional() })
        .nullable()
        .parse(guest)
    },
    async receive(service: PluginService | null, req: PluginDesktopRequest, signal: AbortSignal) {
      if (req.kind === 'image') {
        if (!imageHandler) {
          return null
        }
        const response = await imageHandler(
          new Request(req.url, {
            method: req.method,
            headers: req.range ? { range: req.range } : {},
            signal
          })
        )
        return {
          status: response.status,
          headers: Object.fromEntries(response.headers),
          bytes: response.body ? new Uint8Array(await response.arrayBuffer()) : null
        }
      }
      const plugin = service?.findApprovedPlugin(req.pluginKey, true)
      if (!plugin) {
        throw new Error('Plugin unavailable')
      }
      if (req.kind === 'logs') {
        const logs = service?.getLogsSince(req.pluginKey, req.cursor)
        return logs && !req.cursor ? { cursor: logs.cursor, lines: [] } : logs
      }
      if (req.kind === 'editorOwner') {
        const { pluginEditorWindowKey } = await import('../plugins/view/plugin-host-window-key')
        return pluginEditorWindowKey(runtime, req.filePath, req.alias)
      }
      if (req.kind === 'log') {
        service?.captureLog(req.pluginKey)(req.level, req.line)
        return true
      }
      if (plugin.contentHash !== req.contentHash || plugin.rootDir !== req.rootDir) {
        throw new Error('Plugin changed')
      }
      const { verifyPluginFrameTree } =
        await import('../plugins/panels/frame-serving/plugin-frame-integrity')
      const digests = await verifyPluginFrameTree(plugin)
      const current = service?.findApprovedPlugin(req.pluginKey, true)
      if (!current || current.contentHash !== req.contentHash || current.rootDir !== req.rootDir) {
        throw new Error('Plugin changed')
      }
      return digests ? [...digests] : null
    }
  }
}
