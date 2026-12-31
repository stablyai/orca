import type { DnrEngine } from '../engine'
import { readableDnrRules } from '../rule-compilation/rule-schema'
import type { DnrRule, DnrRulesetSource } from '../rule-compilation/rule-types'
import {
  DnrApiError,
  DNR_API_CONSTANTS,
  DNR_ERRORS,
  DNR_MAX_DISABLED_STATIC_RULES,
  dnrRuleLimitError,
  dnrStaticRuleLimitError,
  type DnrRuleScope
} from './browser-extension-dnr-limits'
import {
  acquireDnrStaticRuleset,
  buildDnrRules,
  readDnrManifestRulesets,
  releaseDnrStaticRuleset,
  type DnrBuiltRuleset,
  type DnrManifestRuleset
} from './browser-extension-dnr-static-rulesets'
import {
  emptyBrowserExtensionDnrState,
  getBrowserExtensionDnrStore,
  readBrowserExtensionDnrState,
  updateBrowserExtensionDnrState,
  type BrowserExtensionDnrState
} from './browser-extension-dnr-store'

/** What one extension's rules need from the session they run in. */
export type DnrExtensionRulesHost = {
  engine: DnrEngine
  profileId: string
  /** Most static rules this extension may enable: its guarantee plus the profile pool left. */
  staticRuleLimit: (extensionId: string) => number
  /** Rules changed: refresh request-path flags and caches. */
  changed: () => void
}

type ScopedRules = { rules: DnrRule[]; built: DnrBuiltRuleset | null }

export type DnrAttachedRuleset = {
  source: DnrRulesetSource
  built: DnrBuiltRuleset
  disabledRuleIds: number[]
}

/** One extension's static, dynamic and session rulesets in one session (RulesMonitorService). */
export class DnrExtensionRules {
  readonly manifestRulesets: DnrManifestRuleset[]
  private readonly enabledStatic = new Map<string, DnrBuiltRuleset>()
  private disabledRuleIds: Record<string, number[]> = {}
  private readonly scoped: Record<DnrRuleScope, ScopedRules> = {
    dynamic: { rules: [], built: null },
    session: { rules: [], built: null }
  }
  private queue: Promise<unknown> = Promise.resolve()
  private unloaded = false
  /** The saved state could not be read, so these are the manifest's defaults and must not be saved. */
  private savedUnread = false
  displayActionCountAsBadgeText = false

  constructor(
    private readonly host: DnrExtensionRulesHost,
    readonly extension: Electron.Extension,
    installTime: number,
    hostPermissionsAlwaysRequired: boolean
  ) {
    this.manifestRulesets = readDnrManifestRulesets(extension.manifest)
    host.engine.setExtension(extension.id, { installTime, hostPermissionsAlwaysRequired })
  }

  /** Runs API updates one at a time, after the initial load, as Chrome sequences them. */
  enqueue<T>(task: () => Promise<T> | T): Promise<T> {
    // Why: the engine and saved state are keyed by extension id, so a replacement would take this work.
    const run = this.queue.then(async () => {
      await this.retrySaved()
      if (this.unloaded) {
        throw new DnrApiError(DNR_ERRORS.internal)
      }
      return task()
    })
    this.queue = run.catch(() => undefined)
    return run
  }

  load(): Promise<void> {
    return this.enqueue(async () => {
      const saved = this.readSaved()
      this.savedUnread = saved === null
      // Failing here would turn an ad blocker off, so it starts with the manifest's rulesets.
      await this.restore(saved ?? emptyBrowserExtensionDnrState())
      await this.restoreScoped('session', () =>
        getBrowserExtensionDnrStore().readSessionRules(this.host.profileId, this.extension)
      )
    })
  }

  private readSaved(): BrowserExtensionDnrState | null {
    try {
      return readBrowserExtensionDnrState(this.host.profileId, this.extension)
    } catch (error) {
      if (!this.savedUnread) {
        console.warn('[browser-extensions] Could not read saved rules:', error)
      }
      return null
    }
  }

  private async restore(state: BrowserExtensionDnrState): Promise<void> {
    this.disabledRuleIds = state.disabledRuleIds
    this.displayActionCountAsBadgeText = state.displayActionCountAsBadgeText
    const wanted = state.enabledRulesetIds
      ? this.manifestRulesets.filter((ruleset) => state.enabledRulesetIds?.includes(ruleset.id))
      : this.manifestRulesets.filter((ruleset) => ruleset.enabled)
    await this.enableStaticWithinLimits(wanted)
    await this.restoreScoped('dynamic', () => readableDnrRules(state.dynamicRules))
  }

  /** After a failed read at load, the saved state takes over as soon as it can be read. */
  private async retrySaved(): Promise<void> {
    const saved = this.savedUnread && !this.unloaded ? this.readSaved() : null
    if (!saved) {
      return
    }
    this.savedUnread = false
    await this.restore(saved)
  }

  /** Saving a change made to the defaults would replace the state that could not be read. */
  private requireSaved(): void {
    if (this.savedUnread) {
      throw new DnrApiError(DNR_ERRORS.internal)
    }
  }

  // Why read lazily: reading session rules drops another version's, possibly this one's replacement.
  private async restoreScoped(scope: DnrRuleScope, read: () => DnrRule[]): Promise<void> {
    const rules = this.unloaded ? [] : read()
    if (rules.length === 0) {
      return
    }
    const result = await buildDnrRules(
      rules,
      this.extension.id,
      { kind: scope },
      'warn',
      () => this.unloaded
    )
    if (result.ok && !this.unloaded) {
      this.setScoped(scope, rules, result.built)
      this.host.changed()
    }
  }

  /** Extension unloaded: its rules leave the engine; the store keeps session rules until uninstall. */
  unload(): void {
    this.unloaded = true
    for (const id of this.enabledStatic.keys()) {
      releaseDnrStaticRuleset(this.extension, id)
    }
    this.enabledStatic.clear()
    this.host.engine.removeExtension(this.extension.id)
    this.host.changed()
  }

  // Load time skips what does not fit, as Chrome ignores rulesets past the limits. Rulesets already
  // on stay on until every wanted one is, so requests are filtered all along.
  private async enableStaticWithinLimits(wanted: DnrManifestRuleset[]): Promise<void> {
    const enabled = new Set<string>()
    let rules = 0
    let regexRules = 0
    for (const ruleset of wanted.slice(
      0,
      DNR_API_CONSTANTS.MAX_NUMBER_OF_ENABLED_STATIC_RULESETS
    )) {
      const active = this.enabledStatic.get(ruleset.id)
      const built = active ?? (await acquireDnrStaticRuleset(this.extension, ruleset))
      if (this.unloaded) {
        releaseDnrStaticRuleset(this.extension, ruleset.id)
        return
      }
      const fits =
        built !== null &&
        rules + built.ruleCount <= this.host.staticRuleLimit(this.extension.id) &&
        regexRules + built.regexRuleCount <= DNR_API_CONSTANTS.MAX_NUMBER_OF_REGEX_RULES
      if (!fits) {
        if (!active) {
          releaseDnrStaticRuleset(this.extension, ruleset.id)
        }
        continue
      }
      enabled.add(ruleset.id)
      rules += built.ruleCount
      regexRules += built.regexRuleCount
      this.attachStatic(ruleset, built)
    }
    for (const ruleset of this.manifestRulesets) {
      if (!enabled.has(ruleset.id)) {
        this.detachStatic(ruleset)
      }
    }
    this.host.changed()
  }

  private attachStatic(ruleset: DnrManifestRuleset, built: DnrBuiltRuleset): void {
    this.enabledStatic.set(ruleset.id, built)
    this.host.engine.setRuleset(this.extension.id, ruleset.source, built.index)
    this.host.engine.setDisabledStaticRuleIds(
      this.extension.id,
      ruleset.id,
      this.disabledRuleIds[ruleset.id] ?? []
    )
  }

  private detachStatic(ruleset: DnrManifestRuleset): void {
    if (this.enabledStatic.delete(ruleset.id)) {
      this.host.engine.setRuleset(this.extension.id, ruleset.source, null)
      releaseDnrStaticRuleset(this.extension, ruleset.id)
    }
  }

  private requireRuleset(id: string): DnrManifestRuleset {
    const ruleset = this.manifestRulesets.find((candidate) => candidate.id === id)
    if (!ruleset) {
      throw new DnrApiError(DNR_ERRORS.invalidRulesetId(id))
    }
    return ruleset
  }

  enabledRulesetIds(): string[] {
    return this.manifestRulesets.filter((r) => this.enabledStatic.has(r.id)).map((r) => r.id)
  }

  staticRuleCount(): number {
    return [...this.enabledStatic.values()].reduce((sum, built) => sum + built.ruleCount, 0)
  }

  usesResponseStage(): boolean {
    return [
      ...this.enabledStatic.values(),
      this.scoped.dynamic.built,
      this.scoped.session.built
    ].some((built) => built?.usesResponseStage === true)
  }

  /** Every attached ruleset, for testMatchOutcome's extension-only engine. */
  attachedRulesets(): DnrAttachedRuleset[] {
    const attached = this.manifestRulesets.flatMap((ruleset): DnrAttachedRuleset[] => {
      const built = this.enabledStatic.get(ruleset.id)
      return built
        ? [
            {
              source: ruleset.source,
              built,
              disabledRuleIds: this.disabledRuleIds[ruleset.id] ?? []
            }
          ]
        : []
    })
    for (const scope of ['dynamic', 'session'] as const) {
      const built = this.scoped[scope].built
      if (built) {
        attached.push({ source: { kind: scope }, built, disabledRuleIds: [] })
      }
    }
    return attached
  }

  updateEnabledRulesets(enableIds: string[], disableIds: string[]): Promise<void> {
    return this.enqueue(async () => {
      this.requireSaved()
      const enable = new Set(enableIds.map((id) => this.requireRuleset(id).id))
      // Why: an id in both lists stays enabled (updateEnabledRulesets gives enable priority).
      const disable = new Set(disableIds.map((id) => this.requireRuleset(id).id))
      const next = this.manifestRulesets.filter(
        (ruleset) =>
          enable.has(ruleset.id) || (this.enabledStatic.has(ruleset.id) && !disable.has(ruleset.id))
      )
      if (next.length > DNR_API_CONSTANTS.MAX_NUMBER_OF_ENABLED_STATIC_RULESETS) {
        throw new DnrApiError(DNR_ERRORS.enabledRulesetCount)
      }
      const added = next.filter((ruleset) => !this.enabledStatic.has(ruleset.id))
      const builds = await Promise.all(
        added.map((ruleset) => acquireDnrStaticRuleset(this.extension, ruleset))
      )
      const built = next.flatMap((ruleset) => {
        const found = this.enabledStatic.get(ruleset.id) ?? builds[added.indexOf(ruleset)]
        return found ? [found] : []
      })
      const error = builds.includes(null)
        ? DNR_ERRORS.internal
        : dnrStaticRuleLimitError(built, this.host.staticRuleLimit(this.extension.id))
      if (error || this.unloaded) {
        added.forEach((ruleset) => releaseDnrStaticRuleset(this.extension, ruleset.id))
        if (error) {
          throw new DnrApiError(error)
        }
        return
      }
      for (const ruleset of this.manifestRulesets) {
        if (!next.includes(ruleset)) {
          this.detachStatic(ruleset)
        }
      }
      added.forEach((ruleset, index) => {
        const built = builds[index]
        if (built) {
          this.attachStatic(ruleset, built)
        }
      })
      updateBrowserExtensionDnrState(this.host.profileId, this.extension, {
        enabledRulesetIds: next.map((ruleset) => ruleset.id)
      })
      this.host.changed()
    })
  }

  disabledRuleIdsFor(rulesetId: string): number[] {
    return [...(this.disabledRuleIds[this.requireRuleset(rulesetId).id] ?? [])]
  }

  updateStaticRules(rulesetId: string, disableIds: number[], enableIds: number[]): Promise<void> {
    return this.enqueue(() => {
      this.requireSaved()
      const ruleset = this.requireRuleset(rulesetId)
      const enable = new Set(enableIds)
      const ids = new Set([...(this.disabledRuleIds[ruleset.id] ?? []), ...disableIds])
      const nextIds = [...ids].filter((id) => !enable.has(id)).sort((a, b) => a - b)
      const next = { ...this.disabledRuleIds, [ruleset.id]: nextIds }
      if (nextIds.length === 0) {
        delete next[ruleset.id]
      }
      const total = Object.values(next).reduce((sum, list) => sum + list.length, 0)
      if (total > DNR_MAX_DISABLED_STATIC_RULES) {
        throw new DnrApiError(DNR_ERRORS.disabledStaticRuleCount)
      }
      this.disabledRuleIds = next
      this.host.engine.setDisabledStaticRuleIds(this.extension.id, ruleset.id, nextIds)
      updateBrowserExtensionDnrState(this.host.profileId, this.extension, {
        disabledRuleIds: next
      })
      this.host.changed()
    })
  }

  getRules(scope: DnrRuleScope, ruleIds?: number[]): DnrRule[] {
    const wanted = ruleIds ? new Set(ruleIds) : null
    return this.scoped[scope].rules.filter((rule) => !wanted || wanted.has(rule.id))
  }

  /** updateDynamicRules / updateSessionRules: removals first, then additions, all or nothing. */
  /** `removeIds` 'all' empties the scope inside the same queued step (a clean start). */
  updateRules(scope: DnrRuleScope, removeIds: number[] | 'all', addRules: unknown[]) {
    return this.enqueue(async () => {
      if (scope === 'dynamic') {
        this.requireSaved()
      }
      const remove = removeIds === 'all' ? null : new Set(removeIds)
      const kept = remove ? this.scoped[scope].rules.filter((rule) => !remove.has(rule.id)) : []
      const candidates = [...kept, ...addRules]
      const added = readableDnrRules(addRules)
      const result = await buildDnrRules(candidates, this.extension.id, { kind: scope }, 'error')
      if (!result.ok) {
        throw new DnrApiError(result.error)
      }
      const rules = [...kept, ...added]
      const limitError = dnrRuleLimitError(scope, rules, result.built.regexRuleCount)
      if (limitError) {
        throw new DnrApiError(limitError)
      }
      if (this.unloaded) {
        return
      }
      this.setScoped(scope, rules, result.built)
      if (scope === 'dynamic') {
        updateBrowserExtensionDnrState(this.host.profileId, this.extension, {
          dynamicRules: rules
        })
      }
      this.host.changed()
    })
  }

  private setScoped(scope: DnrRuleScope, rules: DnrRule[], built: DnrBuiltRuleset | null): void {
    const attached = rules.length > 0 ? built : null
    this.scoped[scope] = { rules, built: attached }
    this.host.engine.setRuleset(this.extension.id, { kind: scope }, attached?.index ?? null)
    if (scope === 'session') {
      getBrowserExtensionDnrStore().writeSessionRules(this.host.profileId, this.extension, rules)
    }
  }

  setDisplayActionCountAsBadgeText(display: boolean): void {
    if (this.savedUnread && !this.readSaved()) {
      throw new DnrApiError(DNR_ERRORS.internal)
    }
    updateBrowserExtensionDnrState(this.host.profileId, this.extension, {
      displayActionCountAsBadgeText: display
    })
    this.displayActionCountAsBadgeText = display
    if (this.savedUnread) {
      void this.enqueue(() => undefined).catch(() => undefined)
    }
  }
}
