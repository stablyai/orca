import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { isUsablePluginLanguagePack } from '#shared/plugins/languages/plugin-language-pack-usability'
import { onTeamCapabilitiesInvalidated } from '../orca-profiles/cloud-auth/active-team-capabilities'
import type { PluginService } from '../plugins/plugin-service'
import type { PluginStartupState } from '../startup/plugin-startup/plugin-startup-state'
import type { Store } from '../persistence/loading-store/store'
import type {
  PluginDesktopAction,
  PluginDesktopSnapshot,
  PluginDesktopRequest
} from '../plugins/plugin-desktop-snapshot'
import { pluginFrameContentRevision } from '../plugins/development/plugin-dev-revision'
import { isPluginErrored } from '../plugins/activation/plugin-activation-policy'
import { currentPluginFrameThemeSnapshot } from '../plugins/panels/guest-isolation/plugin-frame-theme-snapshot'

function snapshot(service?: PluginService): PluginDesktopSnapshot {
  const approved: PluginDesktopSnapshot['approved'] = []
  const blocked: string[] = []
  const runnable: string[] = []
  if (service) {
    for (const entry of service.getDiscovered()) {
      const key = entry.pluginKey
      if (!key) {
        continue
      }
      if (service.options.getPluginKillListEntry?.(key)) {
        blocked.push(key)
      }
      const plugin = service.findApprovedPlugin(key, true)
      if (!plugin || plugin !== entry) {
        continue
      }
      approved.push({ plugin, revision: pluginFrameContentRevision(plugin) })
      if (!isPluginErrored(service, key)) {
        runnable.push(key)
      }
    }
  }
  return {
    approved,
    blocked,
    runnable,
    commands: service?.contentPacks.commands.list() ?? [],
    languages:
      service?.contentPacks.languagePacks
        .list()
        .filter(
          (pack) =>
            isUsablePluginLanguagePack(pack) && service.findApprovedPlugin(pack.pluginKey, true)
        ) ?? []
  }
}

export type PluginDesktopCall = (action: PluginDesktopAction) => Promise<unknown>

export function createPluginDesktop(call: PluginDesktopCall) {
  let previous: PluginDesktopSnapshot | undefined
  let imageHandler: ((request: Request) => Promise<Response>) | undefined
  const publish = (service?: PluginService): void => {
    const next = snapshot(service)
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
    empty: () => publish(),
    bind(
      core: PluginStartupState,
      store: Store,
      service: PluginService,
      register: (cleanup: () => void) => void
    ) {
      let scanned = false
      const send = () => {
        if (scanned && core.pluginService === service) {
          publish(service)
        }
      }
      register(
        service.onDiscoveryCompleted(() => {
          scanned = true
          send()
        })
      )
      register(service.onChanged(send))
      register(
        store.onSettingsChanged((updates) => {
          if (
            'pluginSystemEnabled' in updates ||
            'disabledPlugins' in updates ||
            'pluginConsents' in updates ||
            'devPluginPaths' in updates
          ) {
            send()
          }
        })
      )
      register(onTeamCapabilitiesInvalidated(send))
      if (core.pluginKillListService) {
        register(core.pluginKillListService.onChanged(send))
      }
      service.setRemovalListener(send)
      register(() => service.setRemovalListener(undefined))
      queueMicrotask(() => {
        if (core.pluginService === service) {
          void service.initialize().catch(() => {
            if (!scanned && core.pluginService === service) publish()
          })
        }
      })
    },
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
      if (service?.findApprovedPlugin(req.pluginKey, true) !== plugin) {
        throw new Error('Plugin changed')
      }
      return digests ? [...digests] : null
    }
  }
}
