import { existsSync, readFileSync } from 'node:fs'
import { isPlainRecord } from '../../shared/validation/plain-record'
import type { StatsAggregates, StatsEvent, StatsFile } from './types'

export const STATS_SCHEMA_VERSION = 1

function defaultAggregates(): StatsAggregates {
  return {
    totalAgentsSpawned: 0,
    totalPRsCreated: 0,
    totalAgentTimeMs: 0,
    countedPRs: [],
    firstEventAt: null
  }
}

function defaultStatsFile(): StatsFile {
  return {
    schemaVersion: STATS_SCHEMA_VERSION,
    events: [],
    aggregates: defaultAggregates()
  }
}

function finiteNumberOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function sanitizeAggregates(raw: unknown): StatsAggregates {
  if (!isPlainRecord(raw)) {
    return defaultAggregates()
  }
  return {
    totalAgentsSpawned: finiteNumberOr(raw.totalAgentsSpawned, 0),
    totalPRsCreated: finiteNumberOr(raw.totalPRsCreated, 0),
    totalAgentTimeMs: finiteNumberOr(raw.totalAgentTimeMs, 0),
    countedPRs: Array.isArray(raw.countedPRs)
      ? raw.countedPRs.filter((item): item is string => typeof item === 'string')
      : [],
    firstEventAt:
      typeof raw.firstEventAt === 'number' && Number.isFinite(raw.firstEventAt)
        ? raw.firstEventAt
        : null
  }
}

export function loadStatsFile(statsFile: string): StatsFile {
  try {
    if (existsSync(statsFile)) {
      const parsed: unknown = JSON.parse(readFileSync(statsFile, 'utf-8'))
      if (!isPlainRecord(parsed)) {
        return defaultStatsFile()
      }
      return {
        schemaVersion: finiteNumberOr(parsed.schemaVersion, STATS_SCHEMA_VERSION),
        events: Array.isArray(parsed.events) ? (parsed.events as StatsEvent[]) : [],
        aggregates: sanitizeAggregates(parsed.aggregates)
      }
    }
  } catch (err) {
    console.error('[stats] Failed to load stats, starting fresh:', err)
  }
  return defaultStatsFile()
}
