import type {
  Automation,
  AutomationUpdateInput
} from '../../../shared/automations/automation-definition'
import type { PluginServiceOptions } from '../plugin-service-options'
import { onPluginRemoved } from '../installation/plugin-removal-events'

type PluginStateSource = {
  options: Pick<
    PluginServiceOptions,
    'isPluginSystemEnabled' | 'getDisabledPlugins' | 'getPluginKillListEntry'
  >
  whenReady(): Promise<void>
  onChanged(listener: () => void): () => void
}

type AutomationSource = {
  listAutomationsForScope(params: Record<string, never>): { automations: readonly Automation[] }
  updateAutomations(
    entries: readonly {
      id: string
      updates: Pick<AutomationUpdateInput, 'enabled' | 'createdBy'>
    }[]
  ): Promise<readonly ({ id: string } & ({ automation: Automation } | { error: unknown }))[]>
}

/**
 * Whether the person took the plugin away from this automation: uninstalled it after creating it
 * (`removedAt`), disabled it or all plugins, or Orca blocked it. Only these settings and the
 * uninstall itself count; a plugin missing from a discovery (an unreadable folder, a failed scan)
 * keeps its automations.
 */
export function pluginOwnershipEnded(
  options: PluginStateSource['options'],
  removedAt: ReadonlyMap<string, number>,
  automation: Pick<Automation, 'createdAt'> & { createdBy: { pluginKey: string } }
): boolean {
  const pluginKey = automation.createdBy.pluginKey
  return (
    automation.createdAt <= (removedAt.get(pluginKey) ?? -Infinity) ||
    !options.isPluginSystemEnabled() ||
    options.getDisabledPlugins().includes(pluginKey) ||
    options.getPluginKillListEntry?.(pluginKey) != null
  )
}

/**
 * Pauses the automations of a plugin the person uninstalled or disabled, or Orca blocked, and ends
 * its ownership, so neither re-enabling it nor a later install under the same key resumes or edits
 * them without the person. Sweeps only once the plugin service has loaded.
 */
export function installPluginAutomationOwnershipEnd(
  service: PluginStateSource,
  automations: AutomationSource,
  log: (message: string) => void = console.warn
): () => void {
  // Why times: an install under the same key after the removal owns what it creates.
  const removedAt = new Map<string, number>()
  let ready = false
  let running = false
  let again = false
  const sweep = async (): Promise<void> => {
    if (!ready || running) {
      again = running
      return
    }
    running = true
    try {
      do {
        again = false
        const ended = automations.listAutomationsForScope({}).automations.filter(
          (automation) =>
            automation.createdBy?.kind === 'plugin' &&
            automation.createdBy.endedAt === undefined &&
            pluginOwnershipEnded(service.options, removedAt, {
              createdAt: automation.createdAt,
              createdBy: automation.createdBy
            })
        )
        if (ended.length === 0) {
          continue
        }
        const endedAt = Date.now()
        // Why one batch: per-row updates rewrite and persist the whole list once per automation.
        const results = await automations
          .updateAutomations(
            ended.map((automation) => ({
              id: automation.id,
              updates: {
                enabled: false,
                ...(automation.createdBy ? { createdBy: { ...automation.createdBy, endedAt } } : {})
              }
            }))
          )
          .catch((error: unknown) => ended.map(({ id }) => ({ id, error })))
        for (const result of results) {
          if ('error' in result) {
            log(`[plugins] could not pause automation ${result.id}: ${String(result.error)}`)
          }
        }
      } while (again)
    } finally {
      running = false
    }
  }
  let disposed = false
  const stopChanges = service.onChanged(() => {
    if (!disposed) {
      void sweep()
    }
  })
  const stopRemovals = onPluginRemoved((pluginKey) => {
    if (disposed) {
      return
    }
    removedAt.set(pluginKey, Date.now())
    void sweep()
  })
  void service.whenReady().then(() => {
    if (disposed) {
      return
    }
    ready = true
    void sweep()
  })
  return () => {
    disposed = true
    stopChanges()
    stopRemovals()
  }
}
