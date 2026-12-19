// The panel and worker contract.
import type { ColumnId } from './columns'

export type TicketCard = {
  id: string
  title: string
  phase: string
  workflow: string
  worker: string
  pr: { label: string; href: string | null } | null
  morePrs: number
  usage: string
  needsHuman: boolean
  canary: boolean
}

export type Board = {
  columns: Record<ColumnId, TicketCard[]> | null
  unmapped: TicketCard[]
  error: string | null
  /** Absent on an error board; `canary` is null when no ID pattern is set. */
  statusLabels?: { needsHuman: string; canary: string | null }
  sample?: boolean
}

declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginRequests {
    tickets: { input: null; output: Board }
    'tickets-revision': { input: null; output: number }
    'sample-data': { input: { on: boolean }; output: null }
  }
}
