export type RewindCheckpointStatus =
  | 'capturing'
  | 'ready'
  | 'missing'
  | 'error'
  | 'stale'
  | 'deleting'

export type RewindCheckpointRow = {
  sessionId: string
  itemId: string
  checkpointRef: string
  cwd: string
  wslDistro: string | null
  gitCommonDir: string | null
  /** Where the drive letter of `cwd` led at capture; null off a drive letter, or when not known. */
  folderTarget?: string | null
  /** The real folder when `cwd` went through a link at capture, else null. */
  linkedFolder?: string | null
  /** The workspace filesystem's own clock just before capture; null when it could not be read. */
  workspaceClockMs?: number | null
  status: RewindCheckpointStatus
  capturedAt: number
}

export type RewindCheckpointRead =
  | { kind: 'lookup'; sessionId: string; itemId: string }
  | { kind: 'latest-ready'; sessionId: string; cwd: string; wslDistro: string | null }
  | { kind: 'list-session'; sessionId: string }
  | { kind: 'count-session'; sessionId: string }
  | { kind: 'list-deleting'; limit: number }
  | { kind: 'filter-deleting'; sessionId: string; itemIds: readonly string[] }
  | { kind: 'select-for-prune'; sessionId: string; itemIds: readonly string[] }
  | { kind: 'list-excess'; sessionId: string; maxReady: number; maxTotal: number }

export type RewindCheckpointReadValues = {
  lookup: RewindCheckpointRow | null
  'latest-ready': RewindCheckpointRow | null
  'list-session': RewindCheckpointRow[]
  'count-session': number
  'list-deleting': RewindCheckpointRow[]
  'filter-deleting': string[]
  'select-for-prune': RewindCheckpointRow[]
  'list-excess': RewindCheckpointRow[]
}

export type RewindCheckpointEffect =
  | { kind: 'upsert'; row: RewindCheckpointRow }
  | {
      kind: 'mark-deleting'
      sessionId: string
      itemIds?: readonly string[]
      capturedAt?: number
      onlyDeleting?: boolean
    }
  | { kind: 'delete-exact'; sessionId: string; itemIds: readonly string[]; onlyDeleting?: boolean }
  | { kind: 'delete-session'; sessionId: string }

export type RewindCheckpointEffectValues = {
  upsert: void
  'mark-deleting': void
  'delete-exact': void
  'delete-session': RewindCheckpointRow[]
}

export type RewindCheckpointStorage = {
  readonly readOnly: boolean
  readonly isClosed: boolean
  read<O extends RewindCheckpointRead>(
    operation: O,
    signal?: AbortSignal
  ): Promise<RewindCheckpointReadValues[O['kind']]>
  write<O extends RewindCheckpointEffect>(
    operation: O
  ): Promise<RewindCheckpointEffectValues[O['kind']]>
}
