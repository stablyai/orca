import {
  automaticAccountSwitchAfter,
  readAutomaticAccountSwitchHandledCuts,
  readHandledSwitchRoot,
  formatHandledSwitchWalkEntry,
  mergeAutomaticAccountSwitchHandledCuts
} from '../../../shared/settings/host-owned-settings'
import type { HostAutomaticSwitchAdapterDeps } from '../../runtime/agent-session/installation/automatic-switch-host-adapters'
import type { AutomaticSwitchAdapter } from './automatic-switch-adapter'

/** A busy conversation may finish on the old account after a different conversation moved the host. */
export function followAgyHostMove(
  deps: Pick<HostAutomaticSwitchAdapterDeps, 'settings' | 'isAgyHost' | 'requireStore'>,
  hostAccount: () => string | null
): NonNullable<AutomaticSwitchAdapter['followHostMove']> {
  return (id, source, at, onward, commit) => {
    const target = hostAccount()
    const settings = deps.settings()
    const from = source.replace(/^auth:oauth-business:/, '')
    if (
      !target ||
      !from ||
      from.startsWith('auth:') ||
      target === from ||
      !deps.isAgyHost() ||
      !settings.automaticAccountSwitching ||
      !(at > automaticAccountSwitchAfter(settings, 'antigravity') && at <= Date.now())
    ) {
      return false
    }
    const handled = readAutomaticAccountSwitchHandledCuts(settings, 'antigravity')
    const root = readHandledSwitchRoot(handled, id)
    if (root.stopped || root.visited.has(target) || (onward && !root.present)) {
      return false
    }
    if (commit && !root.visited.has(from)) {
      const store = deps.requireStore()
      if (!store.updateSettings) {
        return false
      }
      store.updateSettings({
        automaticAccountSwitchHandledCuts: {
          ...settings.automaticAccountSwitchHandledCuts,
          antigravity: mergeAutomaticAccountSwitchHandledCuts(handled, [
            formatHandledSwitchWalkEntry(id, [from])
          ])
        }
      })
    }
    return true
  }
}
