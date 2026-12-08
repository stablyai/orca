import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { knowledgeMaintenanceResponseSchema } from '../../shared/knowledge/knowledge-maintenance'
import type { PluginService } from '../plugins/plugin-service'
import { readPluginDeclaredSettings } from '../plugins/storage/plugin-declared-settings'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { onTeamFeatureBlockChanged } from '../orca-profiles/cloud-auth/active-team-capabilities'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '../../shared/orca-profiles/orca-cloud-team-policy'
import { optionalApprovedKnowledgePlugin } from './knowledge-plugin-authority'
import { knowledgeRuntime } from './knowledge-runtime'

class KnowledgeMaintenanceHost {
  private timer: NodeJS.Timeout | null = null
  private controller: AbortController | null = null
  private running = false
  private dirty = false
  private disposed = false
  private warning: string | undefined
  private readonly bootedAt = Date.now()
  private readonly stops: (() => void)[]

  constructor(
    private readonly plugins: PluginService,
    private readonly runtime: OrcaRuntimeService
  ) {
    this.stops = [
      plugins.onChanged(() => this.wake()),
      runtime.onBotsWritten(() => this.wake()),
      onTeamFeatureBlockChanged(ORCA_CLOUD_TEAM_POLICY_FLAGS.bots, () => this.wake())
    ]
    this.schedule(0)
  }

  private wake(): void {
    this.dirty = true
    this.controller?.abort(new Error('Knowledge maintenance host state changed'))
    if (!this.running) {
      this.schedule(0)
    }
  }

  private schedule(delay: number): void {
    if (this.timer) {
      clearTimeout(this.timer)
    }
    if (this.disposed) {
      return
    }
    this.timer = setTimeout(() => {
      this.timer = null
      void this.tick()
    }, delay)
    this.timer.unref()
  }

  private warn(message: string | undefined): void {
    if (message && message !== this.warning) {
      console.warn('[knowledge] maintenance not scheduled or incomplete:', message)
    }
    this.warning = message
  }

  private async tick(): Promise<void> {
    if (this.disposed || this.running) {
      return
    }
    this.running = true
    this.dirty = false
    const controller = new AbortController()
    this.controller = controller
    let delay = 60_000
    try {
      const approved = optionalApprovedKnowledgePlugin()
      if (!approved) {
        return
      }
      this.runtime.bots.assertEnabled()
      const plugin = this.plugins
        .getDiscovered()
        .find((entry) => 'manifest' in entry && entry.manifest.id === 'knowledge')
      if (!plugin || !('manifest' in plugin)) {
        return
      }
      const values = readPluginDeclaredSettings(
        {
          findValidPlugin: (key) => this.plugins.findValidPlugin(key),
          userDataPath: this.plugins.options.userDataPath,
          dataChanged: () => {}
        },
        plugin.pluginKey
      )?.values
      const cron =
        typeof values?.['maintenance.cron'] === 'string' ? values['maintenance.cron'] : '30 3 * * *'
      const configuredZone = values?.['maintenance.timezone']
      const timezone =
        typeof configuredZone === 'string' && configuredZone.trim()
          ? configuredZone.trim()
          : Intl.DateTimeFormat().resolvedOptions().timeZone
      const botIds = this.runtime.bots
        .list()
        .map((bot) => bot.id)
        .sort()
      const key = JSON.stringify(botIds)
      const assertCurrent = () => {
        controller.signal.throwIfAborted()
        approved.assertCurrent()
        this.runtime.bots.assertEnabled()
        if (
          JSON.stringify(
            this.runtime.bots
              .list()
              .map((bot) => bot.id)
              .sort()
          ) !== key
        ) {
          throw new Error('Knowledge maintenance bot roster changed')
        }
      }
      const target = knowledgeRuntime()
      const result = knowledgeMaintenanceResponseSchema.parse(
        await target.worker.call(
          {
            operation: 'maintenance',
            registryDirectory: target.registryDirectory,
            input: { cron, timezone, botIds, now: Date.now(), bootedAt: this.bootedAt }
          },
          {
            audience: { kind: 'operator', botId: 'knowledge-maintenance' },
            writesEnabled: true,
            signal: controller.signal,
            assertCurrent,
            watchRevocation: (revoke) => {
              const stops = [
                approved.watchRevocation(revoke),
                this.runtime.onBotsWritten(() => {
                  try {
                    assertCurrent()
                  } catch {
                    revoke()
                  }
                }),
                onTeamFeatureBlockChanged(ORCA_CLOUD_TEAM_POLICY_FLAGS.bots, () => {
                  try {
                    assertCurrent()
                  } catch {
                    revoke()
                  }
                })
              ]
              return () => stops.forEach((stop) => stop())
            }
          }
        )
      )
      this.warn(result.warning)
      delay = Math.max(0, Math.min(60_000, result.wakeAt - Date.now()))
    } catch (error) {
      if (!controller.signal.aborted) {
        this.warn((error instanceof Error ? error.message : String(error)).slice(0, 1000))
      }
    } finally {
      this.controller = null
      this.running = false
      this.schedule(this.dirty ? 0 : delay)
    }
  }

  dispose(): void {
    this.disposed = true
    this.controller?.abort(new Error('Knowledge maintenance host stopped'))
    if (this.timer) {
      clearTimeout(this.timer)
    }
    this.timer = null
    this.stops.forEach((stop) => stop())
  }
}

let host: KnowledgeMaintenanceHost | undefined
let shutdownAttached = false

export function startKnowledgeMaintenance(
  plugins: PluginService,
  runtime: OrcaRuntimeService
): void {
  host?.dispose()
  host = new KnowledgeMaintenanceHost(plugins, runtime)
  if (!shutdownAttached) {
    getAppEnvironment().onWillQuit(() => {
      host?.dispose()
      host = undefined
    })
    shutdownAttached = true
  }
}
