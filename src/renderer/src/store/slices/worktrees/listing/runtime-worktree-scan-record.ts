import { onRuntimeEnvironmentsRetired } from '../../../../runtime/rpc/environment-revisions/runtime-environment-revision'
import type { AdmittedDetectedWorktreeRefresh } from './worktree-slice-types'

type ScanEntry = {
  promise: Promise<AdmittedDetectedWorktreeRefresh | null>
  resolve: (value: AdmittedDetectedWorktreeRefresh | null) => void
  result?: AdmittedDetectedWorktreeRefresh
}

type HostScanRecord = {
  readyStream: symbol
  scans: Map<string, ScanEntry>
}

export type SharedRuntimeWorktreeScan<R> =
  | { kind: 'reuse'; refresh: AdmittedDetectedWorktreeRefresh }
  | { kind: 'refused'; refusal: R }
  | {
      kind: 'scan'
      forceFresh: boolean
      finish: (refresh: AdmittedDetectedWorktreeRefresh | null) => void
    }

const recordsByEnvironmentId = new Map<string, HostScanRecord>()
const noop = (): void => {}

function dropEntry(entry: ScanEntry): void {
  if (!entry.result) {
    entry.resolve(null)
  }
}

export function markRuntimeWorktreeScanStreamReady(environmentId: string, token: symbol): void {
  const existing = recordsByEnvironmentId.get(environmentId)
  if (existing?.readyStream === token) {
    return
  }
  if (existing) {
    clearRuntimeWorktreeScanStream(environmentId)
  }
  recordsByEnvironmentId.set(environmentId, { readyStream: token, scans: new Map() })
}

export function trackRuntimeWorktreeScanStream<H extends { unsubscribe: () => void }>(
  environmentId: string,
  isCurrent: () => boolean,
  onClose: () => void,
  open: (hooks: { onReady: () => void; onClose: () => void }) => Promise<H>
): Promise<H> {
  const token = Symbol(environmentId)
  clearRuntimeWorktreeScanStream(environmentId)
  const end = (): void => clearRuntimeWorktreeScanStream(environmentId, token)
  return open({
    onReady: () => {
      if (isCurrent()) {
        markRuntimeWorktreeScanStreamReady(environmentId, token)
      }
    },
    onClose: () => {
      end()
      onClose()
    }
  }).then(
    (handle) => ({
      ...handle,
      unsubscribe: () => {
        end()
        handle.unsubscribe()
      }
    }),
    (error: unknown) => {
      end()
      throw error
    }
  )
}

export function clearRuntimeWorktreeScanStream(environmentId?: string, token?: symbol): void {
  if (environmentId === undefined) {
    const records = [...recordsByEnvironmentId.values()]
    recordsByEnvironmentId.clear()
    for (const record of records) {
      record.scans.forEach(dropEntry)
    }
    return
  }
  const record = recordsByEnvironmentId.get(environmentId)
  if (!record || (token !== undefined && record.readyStream !== token)) {
    return
  }
  recordsByEnvironmentId.delete(environmentId)
  record.scans.forEach(dropEntry)
}

export function clearRuntimeWorktreeScans(environmentId: string, repoId?: string): void {
  const record = recordsByEnvironmentId.get(environmentId)
  if (!record) {
    return
  }
  if (repoId !== undefined) {
    const entry = record.scans.get(repoId)
    if (entry) {
      record.scans.delete(repoId)
      dropEntry(entry)
    }
    return
  }
  const entries = [...record.scans.values()]
  record.scans.clear()
  entries.forEach(dropEntry)
}

export async function acquireSharedRuntimeWorktreeScan<R>(
  environmentId: string,
  repoId: string,
  checkRefusal: (refresh: AdmittedDetectedWorktreeRefresh) => R | null
): Promise<SharedRuntimeWorktreeScan<R>> {
  const record = recordsByEnvironmentId.get(environmentId)
  if (!record) {
    return { kind: 'scan', forceFresh: false, finish: noop }
  }
  const existing = record.scans.get(repoId)
  if (existing) {
    const shared = existing.result ?? (await existing.promise)
    if (shared) {
      const refusal = checkRefusal(shared)
      if (refusal === null) {
        return { kind: 'reuse', refresh: shared }
      }
      if (
        recordsByEnvironmentId.get(environmentId) === record &&
        record.scans.get(repoId)?.result === shared
      ) {
        record.scans.delete(repoId)
      }
      return { kind: 'refused', refusal }
    }
    return { kind: 'scan', forceFresh: false, finish: noop }
  }
  let resolve!: (value: AdmittedDetectedWorktreeRefresh | null) => void
  const promise = new Promise<AdmittedDetectedWorktreeRefresh | null>((r) => {
    resolve = r
  })
  const entry: ScanEntry = { promise, resolve }
  record.scans.set(repoId, entry)
  let settled = false
  return {
    kind: 'scan',
    forceFresh: true,
    finish: (refresh) => {
      if (settled) {
        return
      }
      settled = true
      const stillCurrent =
        recordsByEnvironmentId.get(environmentId) === record && record.scans.get(repoId) === entry
      if (
        stillCurrent &&
        refresh?.result.authoritative &&
        !refresh.result.failureKind &&
        !refresh.result.wslDistroStopped
      ) {
        entry.result = refresh
        resolve(refresh)
        return
      }
      if (stillCurrent) {
        record.scans.delete(repoId)
      }
      resolve(null)
    }
  }
}

onRuntimeEnvironmentsRetired((environmentIds) => {
  environmentIds.forEach((id) => clearRuntimeWorktreeScanStream(id))
})
