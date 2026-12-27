import { resolve } from 'node:path'
import { compareAppVersions } from '../../../../shared/app-lifecycle/identity/app-version'
import { BoundedMap } from '../../../../shared/collections/bounded-map'
import {
  codexFreshnessScopeKey,
  parseCodexInitializeVersion,
  type CodexFreshnessScopeInput
} from './codex-cli-freshness-probes'

export type ObservedCliVersion = { readonly version: string; readonly sequence: number }

export type ObserveCliVersionEffect =
  | { readonly kind: 'none' }
  | { readonly kind: 'clear-all' }
  | { readonly kind: 'invalidate-cwd'; readonly scopeKey: string; readonly cwd: string }

function cwdScopeKey(scopeKey: string, cwd: string | undefined): string | null {
  if (!cwd) {
    return null
  }
  const normalized = resolve(cwd)
  return JSON.stringify([
    scopeKey,
    process.platform === 'win32' ? normalized.toLowerCase() : normalized
  ])
}

/** Tracks observed Codex CLI versions both per command scope and per workspace cwd. */
export class CodexObservedVersionIndex {
  private readonly byScope = new BoundedMap<string, ObservedCliVersion>({ maxEntries: 64 })
  private readonly byCwd = new BoundedMap<string, ObservedCliVersion>({ maxEntries: 128 })

  observe(
    input: CodexFreshnessScopeInput,
    initializeResult: unknown,
    nextSequence: () => number
  ): ObserveCliVersionEffect {
    const version = parseCodexInitializeVersion(initializeResult)
    const key = version ? codexFreshnessScopeKey(input) : null
    if (!version || !key) {
      return { kind: 'none' }
    }
    const cwdKey = cwdScopeKey(key, input.cwd)
    const scopeChanged = this.byScope.get(key)?.version !== version
    const prevCwd = cwdKey ? this.byCwd.get(cwdKey) : undefined
    const cwdChanged = cwdKey !== null && prevCwd?.version !== version
    if (!scopeChanged && !cwdChanged) {
      return { kind: 'none' }
    }
    const entry: ObservedCliVersion = { version, sequence: nextSequence() }
    if (scopeChanged) {
      this.byScope.set(key, entry)
    }
    if (cwdKey && cwdChanged) {
      this.byCwd.set(cwdKey, entry)
    }
    if (scopeChanged || prevCwd !== undefined) {
      return { kind: 'clear-all' }
    }
    // First observation for this cwd when scope already held `version`: evict only cwd-scoped probes.
    return input.cwd ? { kind: 'invalidate-cwd', scopeKey: key, cwd: input.cwd } : { kind: 'none' }
  }

  actionableFor(target: {
    readonly scopeKey: string
    readonly cwd: string
    readonly runningVersion: string | null
    readonly reattached: boolean
    readonly diskKnownAtAttach: boolean
    readonly observedSequenceAtLaunch: number
  }): ObservedCliVersion | undefined {
    const running = target.runningVersion
    if (running === null) {
      return undefined
    }
    const actionable = (candidate: ObservedCliVersion | undefined): boolean =>
      !!candidate &&
      candidate.version !== running &&
      (candidate.sequence > target.observedSequenceAtLaunch ||
        (target.reattached &&
          !target.diskKnownAtAttach &&
          compareAppVersions(candidate.version, running) > 0))
    const cwdKey = cwdScopeKey(target.scopeKey, target.cwd)
    const cwdObs = cwdKey ? this.byCwd.get(cwdKey) : undefined
    if (actionable(cwdObs)) {
      return cwdObs
    }
    const scopeObs = this.byScope.get(target.scopeKey)
    return actionable(scopeObs) ? scopeObs : undefined
  }
}
