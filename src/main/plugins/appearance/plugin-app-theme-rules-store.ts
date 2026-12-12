import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import { forEachWithConcurrency } from '../../../shared/concurrency/map-with-concurrency'
import {
  pluginAppThemeRulesSchema,
  type PluginAppThemeRules
} from '../../../shared/plugins/appearance/plugin-app-theme-rules'
import type { PluginThemeRegistration } from '../../../shared/plugins/artifacts/plugin-theme-artifact'
import { writeSecureFileAsync } from '../../../shared/secure-storage/secure-file-async-write'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import { pluginDataDir } from '../storage/plugin-storage-store'
import { PluginHostCallError } from '../workers/host-api/plugin-host-call-scope'

export class PluginAppThemeRulesStore {
  private readonly rules = new Map<string, PluginAppThemeRules | null>()
  private readonly queues = new Map<string, Promise<void>>()

  constructor(
    private readonly options: {
      pluginsDataDir: string
      approved: (pluginKey: string) => ValidDiscoveredPlugin | null
      warn: (pluginKey: string, message: string) => void
    }
  ) {}

  set(
    pluginKey: string,
    configuration: PluginAppThemeRules | null,
    assertActive: () => void
  ): Promise<boolean> {
    return runKeyedSerializedOperation(this.queues, pluginKey, async () => {
      assertActive()
      this.validateThemes(pluginKey, configuration)
      const contents = JSON.stringify(configuration)
      if (JSON.stringify(this.rules.get(pluginKey) ?? null) === contents) {
        return false
      }
      await writeSecureFileAsync(this.file(pluginKey), contents, {
        shouldPublish: () => {
          assertActive()
          return true
        },
        onPublished: () => this.rules.set(pluginKey, configuration)
      })
      return true
    })
  }

  private validateThemes(pluginKey: string, configuration: PluginAppThemeRules | null): void {
    const plugin = this.approved(pluginKey)
    if (!plugin) {
      throw new PluginHostCallError('consent_required', 'appearance owner is not enabled')
    }
    if (configuration) {
      const declared = new Set(plugin.manifest.contributes.themes.map(({ id }) => id))
      const requested = [configuration.anchor, ...configuration.rules.map(({ theme }) => theme)]
      if (configuration.fallback) {
        requested.push(configuration.fallback)
      }
      if (requested.some((id) => !declared.has(id))) {
        throw new PluginHostCallError(
          'invalid_params',
          'context rules need app themes declared by this plugin'
        )
      }
    }
  }

  async reconcile(present: ReadonlySet<string>): Promise<void> {
    for (const key of this.rules.keys()) {
      if (!present.has(key)) {
        this.rules.delete(key)
      }
    }
    await forEachWithConcurrency(
      [...present].filter((key) => !this.rules.has(key)),
      4,
      (key) => runKeyedSerializedOperation(this.queues, key, () => this.load(key))
    )
  }

  decorate(entry: PluginThemeRegistration): PluginThemeRegistration {
    const rules = this.rules.get(entry.pluginKey)
    return rules &&
      entry.id === `plugin:${entry.pluginKey}/${rules.anchor}` &&
      this.approved(entry.pluginKey)
      ? { ...entry, contextRules: rules }
      : entry
  }

  private approved(pluginKey: string): ValidDiscoveredPlugin | null {
    const plugin = this.options.approved(pluginKey)
    return plugin?.manifest.capabilities.some(({ kind }) => kind === 'appearance:write')
      ? plugin
      : null
  }

  private async load(pluginKey: string): Promise<void> {
    if (this.rules.has(pluginKey)) {
      return
    }
    const file = this.file(pluginKey)
    this.rules.set(pluginKey, null)
    try {
      if ((await stat(file)).size > 256 * 1024) {
        throw new Error('contextual appearance rules exceed 256 KiB')
      }
      this.rules.set(
        pluginKey,
        pluginAppThemeRulesSchema.nullable().parse(JSON.parse(await readFile(file, 'utf8')))
      )
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return
      }
      this.options.warn(pluginKey, error instanceof Error ? error.message : String(error))
    }
  }

  private file(pluginKey: string): string {
    return join(pluginDataDir(this.options.pluginsDataDir, pluginKey), 'app-theme-rules.json')
  }
}
