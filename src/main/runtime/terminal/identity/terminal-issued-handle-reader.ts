import type { PtyIncarnationHandleRecord, TerminalHandleRecord } from './terminal-handle-records'
import type { AgentSenderHandleReads } from '../../agent-senders/runtime-agent-sender-associations'
import { runtimeLeafKey } from '../records/runtime-leaf-record-projection'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../records/runtime-terminal-state-records'

type IssuedHandleSource = {
  leafHandle(leaf: RuntimeLeafRecord): string | undefined
  ptyHandles(): ReadonlyMap<string, string>
  incarnations(): ReadonlyMap<string, PtyIncarnationHandleRecord>
  ptys(): ReadonlyMap<string, RuntimePtyWorktreeRecord>
  handles(): ReadonlyMap<string, TerminalHandleRecord>
  runtimeId(): string
  rendererGraphEpoch(): number
  revision?: () => number
  mainSurfacesRevision?: () => unknown
}

const surfaceRevisions = new WeakMap<object, object>()

/** Stands in for a surfaces object: holding an old one keeps its map's undo history alive. */
function surfacesRevision(surfaces: object | undefined): object | undefined {
  if (!surfaces) {
    return undefined
  }
  let revision = surfaceRevisions.get(surfaces)
  if (!revision) {
    revision = {}
    surfaceRevisions.set(surfaces, revision)
  }
  return revision
}

export function readIssuedTerminalHandlesFromIdentity(
  getIdentity: () => {
    readonly leafHandles: ReadonlyMap<string, string>
    readonly reverse: ReadonlyMap<string, string>
    readonly incarnations: ReadonlyMap<string, PtyIncarnationHandleRecord>
    readonly ptys: ReadonlyMap<string, RuntimePtyWorktreeRecord>
    readonly handles: ReadonlyMap<string, TerminalHandleRecord>
    readonly rendererGraphEpoch: number
    readonly revision: number
    readonly bindingRevision: number
  },
  runtimeId: () => string,
  mainSurfaces: () => object | undefined
): AgentSenderHandleReads & { terminalBindingRevision(): number } {
  const reads = readIssuedTerminalHandles({
    leafHandle: (leaf) => getIdentity().leafHandles.get(runtimeLeafKey(leaf.tabId, leaf.leafId)),
    ptyHandles: () => getIdentity().reverse,
    incarnations: () => getIdentity().incarnations,
    ptys: () => getIdentity().ptys,
    handles: () => getIdentity().handles,
    runtimeId,
    rendererGraphEpoch: () => getIdentity().rendererGraphEpoch,
    revision: () => getIdentity().revision,
    mainSurfacesRevision: () => surfacesRevision(mainSurfaces())
  })
  return { ...reads, terminalBindingRevision: () => getIdentity().bindingRevision }
}

/** Display reads existing terminal identities without issuing, adopting or rebinding handles. */
export function readIssuedTerminalHandles(source: IssuedHandleSource): AgentSenderHandleReads {
  return {
    ...(source.revision ? { terminalIdentityRevision: source.revision } : {}),
    ...(source.mainSurfacesRevision ? { mainSurfacesRevision: source.mainSurfacesRevision } : {}),
    readLeafHandle(leaf) {
      const existing = source.leafHandle(leaf)
      const record = existing ? source.handles().get(existing) : undefined
      if (
        existing &&
        record?.rendererGraphEpoch === source.rendererGraphEpoch() &&
        (record.ptyId === leaf.ptyId || !leaf.ptyId) &&
        (record.ptyGeneration === leaf.ptyGeneration || !leaf.ptyId)
      ) {
        return existing
      }
      if (!leaf.ptyId) {
        return null
      }
      const preAllocated = source.ptyHandles().get(leaf.ptyId)
      if (preAllocated) {
        return preAllocated
      }
      const retained = source.incarnations().get(leaf.ptyId)
      const incarnationId = source.ptys().get(leaf.ptyId)?.incarnationId ?? null
      return retained?.incarnationId === incarnationId ? retained.handle : null
    },
    readPtyHandles() {
      let records: Map<string, string> | undefined
      return (pty) => {
        const retained = source.incarnations().get(pty.ptyId)
        if (retained?.incarnationId === pty.incarnationId) {
          return retained.handle
        }
        const direct = source.ptyHandles().get(pty.ptyId)
        if (direct) {
          return direct
        }
        // One fallback index per walk, preserving the first matching canonical record.
        if (!records) {
          records = new Map()
          for (const [handle, record] of source.handles()) {
            if (
              record.runtimeId === source.runtimeId() &&
              record.ptyId &&
              record.tabId.startsWith('pty:') &&
              !records.has(record.ptyId)
            ) {
              records.set(record.ptyId, handle)
            }
          }
        }
        return records.get(pty.ptyId) ?? null
      }
    }
  }
}
