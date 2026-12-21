// The panel and worker contract.
import type { ColumnId } from './columns'

export type TicketCard = {
  id: string
  title: string
  phase: string
  workflow: string
  /** Null when no auto-close rule is known for the ticket. */
  autoClose: boolean | null
  worker: string
  pr: { label: string; href: string | null } | null
  morePrs: number
  usage: string
  needsHuman: boolean
  canary: boolean
  /** Null when the engine reports no CI result for the ticket's PR. */
  ci?: 'passing' | 'failing' | 'pending' | null
  /** Null when the engine reports no review state. */
  review?: 'approved' | 'changes' | 'pending' | null
  merged?: boolean
  /** Why the engine holds the ticket where it is; empty when it gives none. */
  reason: string
  /** Another machine claimed the ticket while one ran it offline; a person picks the result. */
  syncConflict?: boolean
}

export type Board = {
  columns: Record<ColumnId, TicketCard[]> | null
  unmapped: TicketCard[]
  error: string | null
  /** Absent on an error board; `canary` is null when no ID pattern is set. */
  statusLabels?: { needsHuman: string; canary: string | null }
  sample?: boolean
}

export type OpenWorktreeResult =
  | { status: 'opened' | 'none' | 'failed' }
  | { status: 'choose'; choices: { workspaceId: string; label: string }[] }

declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginRequests {
    tickets: { input: null; output: Board }
    'tickets-revision': { input: null; output: number }
    'open-worktree': {
      input: { id: string; workspaceId?: string; reveal?: boolean }
      output: OpenWorktreeResult
    }
    'sample-data': { input: { on: boolean }; output: null }
  }
}
