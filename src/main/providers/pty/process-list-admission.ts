import { isCodexSessionHandoverIdentity } from '../../daemon/protocol/daemon-codex-handover'
import { isAgentSessionOwnerBinding } from '../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import { MAX_CLAIMED_AGENT_PTY_OWNER_ENTRIES } from '../../../shared/agent-session/lifecycle/leases/claimed-agent-pty-owner'
import { cloneAgentSessionOwnerBinding } from '../../../shared/agent-session/lifecycle/leases/claimed-agent-pty-owner-snapshot'
import { isPtyIncarnationId } from '../../../shared/terminal/pty/lifecycle/pty-incarnation'
import {
  cloneForegroundProcessEvidence,
  isForegroundProcessEvidence
} from '../../../shared/terminal/pty/foreground/foreground-process-evidence'
import type { PtyProcessInfo } from './process-info'
import { readWslGuestRoot } from '../../../shared/shell/wsl/wsl-guest-root-marker'

export const MAX_AGGREGATED_PTY_PROCESS_LIST_ENTRIES = 4096
export const MAX_AGGREGATED_PTY_PROCESS_LIST_BYTES = 32 * 1024 * 1024
const MAX_AGGREGATED_PTY_PROCESS_LIST_OWNERS = MAX_CLAIMED_AGENT_PTY_OWNER_ENTRIES
export const PTY_PROCESS_LIST_PROVIDER_BATCH_SIZE = 4

function retainedStringBytes(value: unknown): number | null {
  return typeof value === 'string' ? Buffer.byteLength(value, 'utf8') : null
}

function retainedOptionalStringBytes(value: unknown): number | null {
  return value === undefined ? 0 : retainedStringBytes(value)
}

function retainedOwnerBytes(owner: unknown, ptyId: string): number | null {
  if (!isAgentSessionOwnerBinding(owner) || owner.phase !== 'live' || owner.ptyId !== ptyId) {
    return null
  }
  return [
    owner.claim.keyId,
    owner.claim.identityDigest,
    owner.claim.worktreeScopeDigest,
    owner.claim.agent,
    owner.generation,
    owner.ptyId,
    owner.surface.worktreeId,
    owner.surface.tabId,
    owner.surface.leafId,
    owner.surface.terminalHandle
  ].reduce((total, value) => total + Buffer.byteLength(value, 'utf8'), 0)
}

export class PtyProcessListAdmission {
  private entries = 0
  private retainedBytes = 0
  private owners = 0

  constructor(private readonly capacityError = 'pty_process_list_capacity') {}

  admit(value: PtyProcessInfo): PtyProcessInfo {
    if (typeof value !== 'object' || value === null) {
      throw new Error('invalid_pty_process_list')
    }
    const idBytes = retainedStringBytes(value.id)
    const cwdBytes = retainedStringBytes(value.cwd)
    const titleBytes = retainedStringBytes(value.title)
    const foregroundProcessBytes = retainedOptionalStringBytes(value.foregroundProcess)
    const inventorySourceBytes = retainedOptionalStringBytes(value.inventorySourceId)
    const worktreeIdBytes = retainedOptionalStringBytes(value.worktreeId)
    const terminalHandleBytes = retainedOptionalStringBytes(value.terminalHandle)
    const paneKeyBytes = retainedOptionalStringBytes(value.paneKey)
    const wslDistroBytes =
      value.wslDistro === null ? 0 : retainedOptionalStringBytes(value.wslDistro)
    const wslGuestRoot = readWslGuestRoot(value.wslGuestRoot)
    const evidenceBytes =
      value.foregroundProcessEvidence === undefined
        ? 0
        : isForegroundProcessEvidence(value.foregroundProcessEvidence)
          ? Buffer.byteLength(JSON.stringify(value.foregroundProcessEvidence), 'utf8')
          : null
    if (
      idBytes === null ||
      cwdBytes === null ||
      titleBytes === null ||
      foregroundProcessBytes === null ||
      inventorySourceBytes === null ||
      (value.routed !== undefined && typeof value.routed !== 'boolean') ||
      worktreeIdBytes === null ||
      terminalHandleBytes === null ||
      paneKeyBytes === null ||
      wslDistroBytes === null ||
      evidenceBytes === null ||
      (value.wslGuestRoot !== undefined && !wslGuestRoot) ||
      (value.rootProcessId !== undefined &&
        (!Number.isSafeInteger(value.rootProcessId) || value.rootProcessId <= 0)) ||
      (value.incarnationId !== undefined && !isPtyIncarnationId(value.incarnationId)) ||
      (value.agentSessionOwners !== undefined && !Array.isArray(value.agentSessionOwners))
    ) {
      throw new Error('invalid_pty_process_list')
    }
    if (
      (value.agentSessionOwners?.length ?? 0) >
      MAX_AGGREGATED_PTY_PROCESS_LIST_OWNERS - this.owners
    ) {
      throw new Error(this.capacityError)
    }

    let ownerBytes = 0
    const normalizedOwners = value.agentSessionOwners?.map((owner) => {
      const bytes = retainedOwnerBytes(owner, value.id)
      if (bytes === null) {
        throw new Error('agent_session_ownership_unknown')
      }
      ownerBytes += bytes
      return cloneAgentSessionOwnerBinding(owner)
    })
    const nextEntries = this.entries + 1
    const nextOwners = this.owners + (normalizedOwners?.length ?? 0)
    const nextBytes =
      this.retainedBytes +
      idBytes +
      cwdBytes +
      titleBytes +
      foregroundProcessBytes +
      inventorySourceBytes +
      worktreeIdBytes +
      terminalHandleBytes +
      paneKeyBytes +
      wslDistroBytes +
      evidenceBytes +
      (wslGuestRoot?.startTime.length ?? 0) +
      ownerBytes
    if (
      nextEntries > MAX_AGGREGATED_PTY_PROCESS_LIST_ENTRIES ||
      nextOwners > MAX_AGGREGATED_PTY_PROCESS_LIST_OWNERS ||
      nextBytes > MAX_AGGREGATED_PTY_PROCESS_LIST_BYTES
    ) {
      throw new Error(this.capacityError)
    }
    this.entries = nextEntries
    this.owners = nextOwners
    this.retainedBytes = nextBytes

    return {
      id: value.id,
      cwd: value.cwd,
      title: value.title,
      ...(value.inventorySourceId !== undefined
        ? { inventorySourceId: value.inventorySourceId }
        : {}),
      ...(value.routed !== undefined ? { routed: value.routed } : {}),
      ...(value.foregroundProcess !== undefined
        ? { foregroundProcess: value.foregroundProcess }
        : {}),
      ...(value.incarnationId !== undefined ? { incarnationId: value.incarnationId } : {}),
      ...(value.rootProcessId !== undefined ? { rootProcessId: value.rootProcessId } : {}),
      ...(value.worktreeId !== undefined ? { worktreeId: value.worktreeId } : {}),
      ...(value.terminalHandle !== undefined ? { terminalHandle: value.terminalHandle } : {}),
      ...(value.paneKey !== undefined ? { paneKey: value.paneKey } : {}),
      ...(value.wslDistro !== undefined ? { wslDistro: value.wslDistro } : {}),
      ...(wslGuestRoot ? { wslGuestRoot } : {}),
      ...(value.exiting === true ? { exiting: true as const } : {}),
      ...(value.foregroundProcessEvidence !== undefined
        ? {
            foregroundProcessEvidence: cloneForegroundProcessEvidence(
              value.foregroundProcessEvidence
            )
          }
        : {}),
      ...(isCodexSessionHandoverIdentity(value.codexSessionIdentity)
        ? { codexSessionIdentity: { ...value.codexSessionIdentity } }
        : {}),
      ...(normalizedOwners !== undefined ? { agentSessionOwners: normalizedOwners } : {})
    }
  }
}

export async function visitPtyProcessListingsInBatches<T>(
  sources: Iterable<T>,
  load: (source: T) => Promise<readonly PtyProcessInfo[]>,
  visit: (source: T, processes: readonly PtyProcessInfo[]) => void
): Promise<void> {
  let batch: T[] = []
  for (const source of sources) {
    batch.push(source)
    if (batch.length < PTY_PROCESS_LIST_PROVIDER_BATCH_SIZE) {
      continue
    }
    const listings = await Promise.all(
      batch.map(async (entry) => ({ entry, processes: await load(entry) }))
    )
    for (const listing of listings) {
      visit(listing.entry, listing.processes)
    }
    batch = []
  }
  if (batch.length === 0) {
    return
  }
  const listings = await Promise.all(
    batch.map(async (entry) => ({ entry, processes: await load(entry) }))
  )
  for (const listing of listings) {
    visit(listing.entry, listing.processes)
  }
}
