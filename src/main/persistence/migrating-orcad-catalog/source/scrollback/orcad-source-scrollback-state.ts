import { createHash } from 'node:crypto'

import {
  type OrcadMigrationTerminalScrollbackSnapshot,
  MAX_ORCAD_MIGRATION_SCROLLBACK_SNAPSHOTS,
  MAX_ORCAD_MIGRATION_SCROLLBACK_TOTAL_BYTES
} from '../../../../../shared/orcad-migration/orcad-migration-scrollback'
import type { PersistedState } from '../../../../../shared/orca-profiles/persisted-state-types'
import { TERMINAL_SCROLLBACK_STORE_BYTE_LIMIT } from '../../../../../shared/terminal/replay/terminal-scrollback-limits'
import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'
import {
  makeTerminalScrollbackSnapshotRef,
  readTerminalScrollbackStoredBytesSync,
  readTerminalScrollbackStoredSnapshotSync,
  type TerminalScrollbackSnapshotStorage
} from '../../../../pty/scrollback/terminal-scrollback-snapshots'
import { compareKeys } from '../catalog/orcad-source-key-order'

/** The whole move's limit, not one tab's. */
export const ORCAD_MIGRATION_SCROLLBACK_OVER_LIMIT =
  'more saved terminal history than one move carries: close some terminal tabs'

export type ProjectedOrcadMigrationScrollback = {
  session: WorkspaceSessionState
  snapshots: OrcadMigrationTerminalScrollbackSnapshot[]
  blockedItems: string[]
  leftBehindItems: string[]
}

type ScrollbackDigest = { sha256: string; byteLength: number }

/**
 * Digests one check's exports share, so its history is read and hashed once. A saved file may be
 * rewritten later: an export that is journaled or sent must never be given one.
 */
export type OrcadMigrationScrollbackDigests = Map<
  string,
  ScrollbackDigest & { buffer?: string; sourceRef?: string }
>

export type OrcadMigrationScrollbackReading = {
  /**
   * A WSL move's panes whose daemon checkpoint travels as a `terminal-history` blob: the host's
   * daemon restores it, so no renderer snapshot or ref may also paint it.
   */
  daemonHistoryLeaf?: (tabId: string, leafId: string) => boolean
  digests?: OrcadMigrationScrollbackDigests
}

export function hasDuplicateOrcadMigrationScrollbackDescriptors(
  snapshots: readonly OrcadMigrationTerminalScrollbackSnapshot[]
): boolean {
  const refs = new Set<string>()
  const leaves = new Set<string>()
  for (const snapshot of snapshots) {
    const leaf = `${snapshot.tabId}\0${snapshot.leafId}`
    if (refs.has(snapshot.ref) || leaves.has(leaf)) {
      return true
    }
    refs.add(snapshot.ref)
    leaves.add(leaf)
  }
  return false
}

export function projectOrcadMigrationSessionScrollback(
  session: WorkspaceSessionState,
  storage?: TerminalScrollbackSnapshotStorage,
  /** "Move anyway" can retain untransferable history while moving its pane. */
  leaveBehind = false,
  { daemonHistoryLeaf, digests }: OrcadMigrationScrollbackReading = {}
): ProjectedOrcadMigrationScrollback {
  // Copied without its inline history, which can run to hundreds of megabytes and is dropped below.
  const projected = structuredClone({
    ...session,
    terminalLayoutsByTabId: Object.fromEntries(
      Object.entries(session.terminalLayoutsByTabId ?? {}).map(
        ([tabId, { buffersByLeafId: _inline, ...layout }]) => [tabId, layout]
      )
    ),
    localOnlyScrollbackByTabId: undefined
  })
  const snapshots: OrcadMigrationTerminalScrollbackSnapshot[] = []
  const blockedItems: string[] = []
  const leftBehindItems: string[] = []
  let totalBytes = 0
  for (const [tabId, layout] of Object.entries(projected.terminalLayoutsByTabId)) {
    const sourceLayout = session.terminalLayoutsByTabId[tabId]
    const localOnly = session.localOnlyScrollbackByTabId?.[tabId]
    const refs: Record<string, string> = {}
    const leafIds = new Set([
      ...Object.keys(sourceLayout.buffersByLeafId ?? {}),
      ...Object.keys(localOnly ?? {}),
      ...Object.keys(sourceLayout.scrollbackRefsByLeafId ?? {})
    ])
    for (const leafId of [...leafIds].sort(compareKeys)) {
      // Its checkpoint is newer than any snapshot saved before, and the host restores it itself.
      if (daemonHistoryLeaf?.(tabId, leafId)) {
        continue
      }
      const buffer = inlineLeafBuffer(localOnly, sourceLayout.buffersByLeafId, leafId)
      const sourceRef = sourceLayout.scrollbackRefsByLeafId?.[leafId]
      const ref = buffer ? makeTerminalScrollbackSnapshotRef(tabId, leafId) : sourceRef
      const digest = leafScrollbackDigest({ tabId, leafId, buffer, sourceRef }, digests, () =>
        buffer
          ? Buffer.from(buffer, 'utf8')
          : sourceRef
            ? readTerminalScrollbackStoredSnapshotSync(sourceRef, storage)
            : 'absent'
      )
      if (digest === 'absent') {
        // Nothing was saved, so the pane moves with no history to lose.
        continue
      }
      if (!ref || !digest) {
        ;(leaveBehind ? leftBehindItems : blockedItems).push(
          `saved terminal history Orca could not read for tab ${tabId}`
        )
        continue
      }
      if (
        leaveBehind &&
        (snapshots.length + 1 > MAX_ORCAD_MIGRATION_SCROLLBACK_SNAPSHOTS ||
          totalBytes + digest.byteLength > MAX_ORCAD_MIGRATION_SCROLLBACK_TOTAL_BYTES)
      ) {
        leftBehindItems.push(`saved terminal history over the move's limit for tab ${tabId}`)
        continue
      }
      totalBytes += digest.byteLength
      refs[leafId] = ref
      snapshots.push({
        tabId,
        leafId,
        ref,
        sha256: digest.sha256,
        byteLength: digest.byteLength
      })
    }
    if (Object.keys(refs).length > 0) {
      layout.scrollbackRefsByLeafId = refs
    } else {
      delete layout.scrollbackRefsByLeafId
    }
  }
  // Route both inline stores through snapshots; a few large panes would overflow the manifest.
  delete projected.localOnlyScrollbackByTabId
  if (
    snapshots.length > MAX_ORCAD_MIGRATION_SCROLLBACK_SNAPSHOTS ||
    totalBytes > MAX_ORCAD_MIGRATION_SCROLLBACK_TOTAL_BYTES
  ) {
    blockedItems.push(ORCAD_MIGRATION_SCROLLBACK_OVER_LIMIT)
  }
  snapshots.sort((left, right) =>
    compareKeys(`${left.tabId}\0${left.leafId}`, `${right.tabId}\0${right.leafId}`)
  )
  return { session: projected, snapshots, blockedItems, leftBehindItems }
}

/** `'absent'` when nothing was saved; null when it can't be read or is too large. */
function leafScrollbackDigest(
  leaf: { tabId: string; leafId: string; buffer?: string; sourceRef?: string },
  digests: OrcadMigrationScrollbackDigests | undefined,
  read: () => Buffer | 'absent' | null
): ScrollbackDigest | 'absent' | null {
  const { buffer, sourceRef } = leaf
  const key = `${leaf.tabId}\0${leaf.leafId}`
  const known = digests?.get(key)
  if (known && known.buffer === buffer && known.sourceRef === sourceRef) {
    return known
  }
  const bytes = read()
  if (bytes === 'absent') {
    return 'absent'
  }
  if (!bytes || bytes.length > TERMINAL_SCROLLBACK_STORE_BYTE_LIMIT) {
    return null
  }
  const digest = {
    sha256: createHash('sha256').update(bytes).digest('hex'),
    byteLength: bytes.length
  }
  digests?.set(key, { ...digest, buffer, sourceRef })
  return digest
}

export function readOrcadMigrationSourceScrollbackChunk(args: {
  state: PersistedState
  descriptor: OrcadMigrationTerminalScrollbackSnapshot
  offset: number
  length: number
  storage?: TerminalScrollbackSnapshotStorage
  /** Pending exports can read retained files even after their tabs close. */
  retained?: boolean
}): { bytesBase64: string; totalBytes: number; eof: boolean } {
  const bytes = findSnapshotBytes(args.state, args.descriptor, args.storage, args.retained)
  if (!bytes) {
    throw new Error('orcad_migration_source_snapshot_changed')
  }
  if (!Number.isSafeInteger(args.offset) || args.offset < 0 || args.offset > bytes.length) {
    throw new Error('orcad_migration_source_snapshot_offset_invalid')
  }
  const end = Math.min(bytes.length, args.offset + args.length)
  return {
    bytesBase64: bytes.subarray(args.offset, end).toString('base64'),
    totalBytes: bytes.length,
    eof: end === bytes.length
  }
}

export function findSnapshotBytes(
  state: PersistedState,
  descriptor: OrcadMigrationTerminalScrollbackSnapshot,
  storage?: TerminalScrollbackSnapshotStorage,
  retained = false
): Buffer | null {
  for (const session of sessionPartitions(state)) {
    const layout = session.terminalLayoutsByTabId?.[descriptor.tabId]
    if (!layout) {
      continue
    }
    const buffer = inlineLeafBuffer(
      session.localOnlyScrollbackByTabId?.[descriptor.tabId],
      layout.buffersByLeafId,
      descriptor.leafId
    )
    const ref = layout.scrollbackRefsByLeafId?.[descriptor.leafId]
    const bytes = buffer
      ? Buffer.from(buffer, 'utf8')
      : ref === descriptor.ref
        ? readTerminalScrollbackStoredBytesSync(ref, storage)
        : null
    if (matchesOrcadMigrationSnapshotBytes(bytes, descriptor)) {
      return bytes
    }
  }
  const stored = retained ? readTerminalScrollbackStoredBytesSync(descriptor.ref, storage) : null
  return matchesOrcadMigrationSnapshotBytes(stored, descriptor) ? stored : null
}

/** Local-only wins, as in `resolveLeafScrollbackBuffers`: the ordinary park writes it last. */
function inlineLeafBuffer(
  localOnly: Record<string, string> | undefined,
  shared: Record<string, string> | undefined,
  leafId: string
): string | undefined {
  return localOnly?.[leafId] || shared?.[leafId] || undefined
}

export function matchesOrcadMigrationSnapshotBytes(
  bytes: Buffer | null,
  descriptor: OrcadMigrationTerminalScrollbackSnapshot
): bytes is Buffer {
  return (
    bytes !== null &&
    bytes.length === descriptor.byteLength &&
    createHash('sha256').update(bytes).digest('hex') === descriptor.sha256
  )
}

function sessionPartitions(state: PersistedState): WorkspaceSessionState[] {
  return [state.workspaceSession, ...Object.values(state.workspaceSessionsByHostId ?? {})].filter(
    (session): session is WorkspaceSessionState => session !== undefined
  )
}
