import { dirname } from 'node:path'
import { vibeUsageHash } from './live-usage-index'
import { commonVibeRates, type VibeRates } from './model-pricing'
import type { VibeSessionReading } from './session-reader'
import type { VibeReadingSource, VibeSessionRollup } from './types'

function ratesWithFallback(rates?: VibeRates | null, fallback?: VibeRates | null) {
  if (!fallback) {
    return rates ?? null
  }
  return {
    input: rates?.input ?? fallback.input,
    cached: rates?.cached ?? fallback.cached,
    output: rates?.output ?? fallback.output
  }
}

function rank(a: VibeSessionReading, b: VibeSessionReading) {
  return (
    a.event.timestamp.localeCompare(b.event.timestamp) || a.event.totalTokens - b.event.totalTokens
  )
}

/** Source paths stay in the profile's worker cache. Recovery never opens a cached path. */
export class NativeReadingSelection {
  private readonly homes = new Map<
    string,
    {
      home: string
      prices: ReadonlyMap<string, VibeRates | null>
      roots: Set<string>
      configRejected: boolean
      deniedRoots: Set<string>
      deniedSessions: Set<string>
    }
  >()
  private readonly candidates = new Map<string, Map<string, VibeReadingSource>>()
  private readonly located = new Set<string>()
  readonly deniedHomes = new Set<string>()

  register(
    home: string,
    prices: ReadonlyMap<string, VibeRates | null>,
    roots: Set<string>,
    configRejected: boolean
  ) {
    const key = vibeUsageHash(home)
    if (configRejected) {
      this.deniedHomes.add(home)
    }
    this.homes.set(key, {
      home,
      prices,
      roots,
      configRejected,
      deniedRoots: new Set(),
      deniedSessions: new Set()
    })
    return key
  }

  deny(home: string, path: string, scope: 'root' | 'session') {
    const account = this.homes.get(home)!
    const paths = scope === 'root' ? account.deniedRoots : account.deniedSessions
    paths.add(path)
    this.deniedHomes.add(account.home)
  }

  private denied(home: string, path?: string) {
    const account = this.homes.get(home)
    if (!account) {
      return false
    }
    if (account.configRejected && (!path || !account.roots.has(dirname(path)))) {
      return true
    }
    return path
      ? account.deniedSessions.has(path) || account.deniedRoots.has(dirname(path))
      : [...account.roots].every((root) => account.deniedRoots.has(root))
  }

  private configured(home: string, reading: VibeSessionReading) {
    return reading.event.model ? this.homes.get(home)?.prices.get(reading.event.model) : undefined
  }

  private add(source: VibeReadingSource) {
    const id = source.reading.event.sessionId
    const rows = this.candidates.get(id) ?? new Map<string, VibeReadingSource>()
    const key = JSON.stringify([source.home, source.path])
    if (!rows.has(key)) {
      rows.set(key, source)
    }
    this.candidates.set(id, rows)
  }

  observe(home: string, path: string, reading: VibeSessionReading | null) {
    if (!reading) {
      return
    }
    this.add({ home, path, reading })
  }

  recoverCachedPath(
    path: string,
    reading: VibeSessionReading | null,
    previous: ReadonlyMap<string, VibeSessionRollup>
  ) {
    if (!reading) {
      return false
    }
    const cached = previous.get(reading.event.sessionId)
    if (cached?.readingSources) {
      return cached.readingSources.some(
        (source) => source.path === path && this.denied(source.home, path)
      )
    }
    if (!cached?.readingHomes) {
      return false
    }
    let recovered = false
    for (const home of cached.readingHomes) {
      const account = this.homes.get(home)
      if (!account || account.configRejected || !account.roots.has(dirname(path))) {
        continue
      }
      const saved = cached.recoveryReading
      // An older path index has no owner field. Match its observation against the verified rollup.
      if (saved && rank(saved, reading) !== 0) {
        continue
      }
      this.located.add(JSON.stringify([cached.id, home]))
      if (!this.denied(home, path)) {
        continue
      }
      const fallback =
        cached.readingHomes.length === 1 && saved && saved.event.model === reading.event.model
          ? saved.event.rates
          : null
      this.add({ home, path, reading, ...(fallback ? { lastConfiguredRates: fallback } : {}) })
      recovered = true
    }
    return recovered
  }

  finish(previous: ReadonlyMap<string, VibeSessionRollup>) {
    const unresolved = new Set<string>()
    let preserveSourceCache = false
    if (this.deniedHomes.size) {
      for (const row of previous.values()) {
        if (row.readingSources) {
          for (const source of row.readingSources) {
            if (this.denied(source.home, source.path)) {
              this.add(source)
            } else if (!source.path && this.partiallyDenied(source.home)) {
              preserveSourceCache = true
            }
          }
        } else if (row.readingHomes?.every((home) => this.homes.has(home))) {
          // A v5 rollup without its path index proves only complete owner unavailability.
          if (
            row.readingHomes.length > 1 &&
            row.readingHomes.every((home) => this.denied(home)) &&
            !this.candidates.has(row.id)
          ) {
            unresolved.add(row.id)
            continue
          }
          for (const home of row.readingHomes) {
            if (this.located.has(JSON.stringify([row.id, home]))) {
              continue
            }
            if (row.readingHomes.length === 1 && this.denied(home)) {
              if (row.recoveryReading) {
                this.add({ home, reading: row.recoveryReading })
              } else if (!this.candidates.has(row.id)) {
                unresolved.add(row.id)
              }
            } else if (this.partiallyDenied(home)) {
              preserveSourceCache = true
            }
          }
        }
      }
    }
    const readings = new Map<string, VibeSessionReading>()
    const readingHomes = new Map<string, string[]>()
    const readingSources = new Map<string, VibeReadingSource[]>()
    for (const [id, rows] of this.candidates) {
      const sources = [...rows.values()].sort(
        (a, b) =>
          this.homes.get(a.home)!.home.localeCompare(this.homes.get(b.home)!.home) ||
          (a.path ?? '').localeCompare(b.path ?? '')
      )
      const observed: VibeReadingSource[] = []
      const winners = new Set<string>()
      let winner: VibeSessionReading | undefined
      for (const source of sources) {
        const { home, reading } = source
        const current = this.configured(home, reading)
        const remembered = ratesWithFallback(current, source.lastConfiguredRates)
        observed.push(remembered ? { ...source, lastConfiguredRates: remembered } : source)
        const order = winner ? rank(reading, winner) : 1
        if (order < 0) {
          continue
        }
        // Keep effective prices for pathless v5 readings and while the config is unreadable.
        const rates =
          source.path && !this.homes.get(home)?.configRejected
            ? ratesWithFallback(
                current,
                ratesWithFallback(reading.event.rates, source.lastConfiguredRates)
              )
            : ratesWithFallback(remembered, reading.event.rates)
        if (!winner || order > 0) {
          winner = { ...reading, event: { ...reading.event, rates } }
          winners.clear()
        } else {
          winner.event.rates =
            winner.event.model === reading.event.model
              ? commonVibeRates(winner.event.rates, rates)
              : null
        }
        winners.add(home)
      }
      if (winner) {
        readings.set(id, winner)
        readingHomes.set(id, [...winners])
        readingSources.set(id, observed)
      }
    }
    return {
      readings,
      readingHomes,
      readingSources,
      unresolved,
      preserveSourceCache,
      deniedHomes: this.deniedHomes
    }
  }

  private partiallyDenied(home: string) {
    const account = this.homes.get(home)
    return !!account && this.deniedHomes.has(account.home)
  }
}
