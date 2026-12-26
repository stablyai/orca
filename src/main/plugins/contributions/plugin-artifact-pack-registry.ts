import type { PluginContentVerifier } from '../artifacts/plugin-content-integrity'
import {
  mapWithConcurrency,
  settleAllOrThrowFirst
} from '../../../shared/concurrency/map-with-concurrency'
import { errorMessage } from '../../../shared/errors/error-message'
import {
  isInvalidDiscoveredPlugin,
  type DiscoveredPlugin,
  type ValidDiscoveredPlugin
} from '../discovery/plugin-discovery'

const ARTIFACT_PACK_LOAD_CONCURRENCY = 4

type ArtifactPackLoadResult<Entry> =
  | { pluginKey: string; entries: Entry[] }
  | { pluginKey: string; error: string }

type LoadedContributions<Entry> = Entry | readonly Entry[] | null

function isLoadedEntryArray<Entry>(loaded: Entry | readonly Entry[]): loaded is readonly Entry[] {
  return Array.isArray(loaded)
}

function loadedEntries<Entry>(loaded: LoadedContributions<Entry>): Entry[] {
  if (loaded === null) {
    return []
  }
  return isLoadedEntryArray(loaded) ? loaded.slice() : [loaded]
}

/** Reject all contributions from a plugin if any declared content fails verification or parsing. */
export class PluginArtifactPackRegistry<Contribution, Entry> {
  private entries: Entry[] = []
  private readonly errors = new Map<string, string>()

  constructor(
    private readonly options: {
      contentVerifier: PluginContentVerifier
      contributions: (plugin: ValidDiscoveredPlugin) => readonly Contribution[]
      /** Resolve null to validate a contribution without publishing it; an array publishes several. */
      load: (
        plugin: ValidDiscoveredPlugin,
        contribution: Contribution
      ) => Promise<LoadedContributions<Entry>>
      /** Reject a plugin whose loaded entries conflict, e.g. duplicate public ids. */
      validateEntries?: (plugin: ValidDiscoveredPlugin, entries: readonly Entry[]) => void
      overlay?(entries: readonly Entry[]): readonly Entry[]
    }
  ) {}

  list(): readonly Entry[] {
    return this.options.overlay?.(this.entries) ?? this.entries
  }

  error(pluginKey: string): string | null {
    return this.errors.get(pluginKey) ?? null
  }

  async reconcile(
    discovered: readonly DiscoveredPlugin[],
    isApproved: (plugin: ValidDiscoveredPlugin) => boolean
  ): Promise<void> {
    const candidates = this.candidates(discovered, isApproved)
    const results = await mapWithConcurrency(
      candidates,
      ARTIFACT_PACK_LOAD_CONCURRENCY,
      async (plugin): Promise<ArtifactPackLoadResult<Entry>> => {
        try {
          await this.options.contentVerifier.verify(plugin)
          // Why drain: a fast failure must not leave sibling loads running past this reconcile.
          const loaded = await settleAllOrThrowFirst(
            this.options
              .contributions(plugin)
              .map((contribution) => this.options.load(plugin, contribution))
          )
          const entries = loaded.flatMap(loadedEntries<Entry>)
          this.options.validateEntries?.(plugin, entries)
          return { pluginKey: plugin.pluginKey, entries }
        } catch (error) {
          return {
            pluginKey: plugin.pluginKey,
            error: errorMessage(error)
          }
        }
      }
    )
    this.entries = results.flatMap((result) => ('entries' in result ? result.entries : []))
    this.errors.clear()
    for (const result of results) {
      if ('error' in result) {
        this.errors.set(result.pluginKey, result.error)
      }
    }
  }

  protected hasCandidates(
    discovered: readonly DiscoveredPlugin[],
    isApproved: (plugin: ValidDiscoveredPlugin) => boolean
  ): boolean {
    return this.candidates(discovered, isApproved).length > 0
  }

  private candidates(
    discovered: readonly DiscoveredPlugin[],
    isApproved: (plugin: ValidDiscoveredPlugin) => boolean
  ): ValidDiscoveredPlugin[] {
    return discovered.filter(
      (plugin): plugin is ValidDiscoveredPlugin =>
        !isInvalidDiscoveredPlugin(plugin) &&
        isApproved(plugin) &&
        this.options.contributions(plugin).length > 0
    )
  }
}
