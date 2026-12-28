import { RELAY_REGIONS, type RelayRegion } from '@orca-cloud/relay-contract/relay-regions'
import type { SqlRow } from '../database/database.js'

export type CellRow = { cellId: string; cellUrl: string; region: RelayRegion }

export function text(row: SqlRow, field: string): string {
  const value = row[field]
  if (typeof value !== 'string') {
    throw new Error(`invalid_${field}`)
  }
  return value
}

export function integer(row: SqlRow, field: string): number {
  const value = Number(row[field])
  if (!Number.isSafeInteger(value)) {
    throw new Error(`invalid_${field}`)
  }
  return value
}

export function optionalText(row: SqlRow, field: string): string | undefined {
  if (row[field] === null || row[field] === undefined) {
    return undefined
  }
  return text(row, field)
}

export function optionalInteger(row: SqlRow, field: string): number | undefined {
  if (row[field] === null || row[field] === undefined) {
    return undefined
  }
  return integer(row, field)
}

export function relayRegion(row: SqlRow, field: string): RelayRegion {
  const value = text(row, field)
  if (!RELAY_REGIONS.includes(value as RelayRegion)) {
    throw new Error(`invalid region field ${field}`)
  }
  return value as RelayRegion
}

export function optionalRelayRegion(row: SqlRow, field: string): RelayRegion | undefined {
  const value = optionalText(row, field)
  if (value === undefined) {
    return undefined
  }
  if (!RELAY_REGIONS.includes(value as RelayRegion)) {
    throw new Error(`invalid region field ${field}`)
  }
  return value as RelayRegion
}

export function cellFromRow(row: SqlRow, region: RelayRegion): CellRow {
  return { cellId: text(row, 'cell_id'), cellUrl: text(row, 'cell_url'), region }
}
