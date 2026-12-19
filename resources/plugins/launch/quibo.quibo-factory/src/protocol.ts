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
}

export type Board = {
  columns: Record<ColumnId, TicketCard[]> | null
  unmapped: TicketCard[]
  error: string | null
}

declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginRequests {
    tickets: { input: null; output: Board }
  }
}
