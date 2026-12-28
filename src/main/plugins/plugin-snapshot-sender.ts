import { isUsablePluginLanguagePack } from '#shared/plugins/languages/plugin-language-pack-usability'
import { onTeamCapabilitiesInvalidated } from '../orca-profiles/cloud-auth/active-team-capabilities'
import type { PluginService } from './plugin-service'
import type { PluginStartupState } from '../startup/plugin-startup/plugin-startup-state'
import type { Store } from '../persistence/loading-store/store'
import type { PluginDesktopSnapshot } from './plugin-desktop-snapshot'
import { pluginFrameContentRevision } from './development/plugin-dev-revision'
import { isPluginErrored } from './activation/plugin-activation-policy'

function snapshot(service: PluginService): PluginDesktopSnapshot {
  const approved: PluginDesktopSnapshot['approved'] = []
  const blocked: string[] = []
  const runnable: string[] = []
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
  return {
    approved,
    blocked,
    runnable,
    commands: service.contentPacks.commands.list(),
    languages: service.contentPacks.languagePacks
      .list()
      .filter(
        (pack) =>
          isUsablePluginLanguagePack(pack) && service.findApprovedPlugin(pack.pluginKey, true)
      )
  }
}

export function bindPluginSnapshot(
  core: PluginStartupState,
  store: Store,
  service: PluginService,
  register: (cleanup: () => void) => void,
  publish: (snapshot?: PluginDesktopSnapshot) => void
): void {
  let scanned = false
  const send = () => {
    if (scanned && core.pluginService === service) {
      publish(snapshot(service))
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
        if (!scanned && core.pluginService === service) {
          publish()
        }
      })
    }
  })
}
