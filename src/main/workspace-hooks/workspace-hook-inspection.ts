import { randomUUID } from 'node:crypto'
import { access } from 'node:fs/promises'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../shared/concurrency/abort-signal-reason'
import { PrioritySemaphore } from '../../shared/concurrency/priority-semaphore'
import { sharedPromiseSettlementWaiters } from '../../shared/concurrency/promise-settlement-waiters'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { readNodeFileWithinLimit } from '../../shared/file-content/node-bounded-file-reader'
import { scopeHooksToRepoKind } from '../../shared/folder-workspaces/folder-workspace-hooks'
import { parseOrcaYaml } from '../../shared/workspace-setup/orca-yaml'
import { MAX_ORCA_YAML_BYTES } from '../../shared/workspace-setup/orca-yaml-file-limit'
import type { WorkspaceHookOwner } from '../../shared/workspace-setup/hooks/workspace-hook-owner'
import { blockedWslDistroForPath } from '../wsl/filesystem/wsl-unc-access-gate'
import { orcaYamlPath } from './hooks'
import { iterateLfScriptLines } from './setup-runner-script-text'

// Unknown keys suggest a newer config format; let the UI offer an update.
const RECOGNIZED_ORCA_YAML_KEYS = new Set([
  'scripts',
  'setupAgentStartupPolicy',
  'issueCommand',
  'defaultTabs',
  'environmentRecipes',
  'worktree'
])

function hasUnrecognizedOrcaYamlKeys(content: string): boolean {
  for (const line of iterateLfScriptLines(content)) {
    // A bare key: is valid YAML when its block value follows on the next line.
    const match = line.match(/^([A-Za-z][A-Za-z0-9_-]*):(\s|$)/)
    if (match != null && !RECOGNIZED_ORCA_YAML_KEYS.has(match[1])) {
      return true
    }
  }
  return false
}

// Settings checks multiple repos at once. Keep libuv workers free for unrelated I/O.
const hookInspectionSlots = new PrioritySemaphore(2)
// Separate 1-permit lane for CLI approval pre-reads: stalled Settings scans can't block it, and 2+1 <= 3 libuv workers.
const approvalHookReadSlots = new PrioritySemaphore(1)
const activeInspectionScopes = new Map<string, AbortController>()

type InFlightOrcaYamlRead = {
  promise: Promise<string>
  controller: AbortController
  waiters: number
  settled: boolean
}
// Coalesces concurrent inspection reads of the same orca.yaml so retries never multiply native I/O.
const inFlightOrcaYamlReads = new Map<string, InFlightOrcaYamlRead>()

export const ABORTED_HOOK_INSPECTION = {
  status: 'error' as const,
  hasHooks: false,
  hooks: null,
  mayNeedUpdate: false
}

/** Ties nested IPC hook checks to an outer request so timeout/abort evicts queued waiters before disk I/O. */
export function beginHookInspectionScope(outerSignal?: AbortSignal): {
  token: string
  signal: AbortSignal
  dispose: () => void
} {
  const token = randomUUID()
  const controller = new AbortController()
  const onOuterAbort = (): void => {
    controller.abort(outerSignal?.reason)
  }
  if (outerSignal?.aborted) {
    controller.abort(outerSignal.reason)
  } else if (outerSignal) {
    outerSignal.addEventListener('abort', onOuterAbort, { once: true })
  }
  activeInspectionScopes.set(token, controller)
  let disposed = false
  return {
    token,
    signal: controller.signal,
    dispose: () => {
      if (disposed) {
        return
      }
      disposed = true
      outerSignal?.removeEventListener('abort', onOuterAbort)
      activeInspectionScopes.delete(token)
      controller.abort()
    }
  }
}

/** Returns `'expired'` when a scoped token's outer request already settled, so callers skip semaphore admission. */
export function resolveHookInspectionSignal(token?: string): AbortSignal | 'expired' | undefined {
  if (!token) {
    return undefined
  }
  const controller = activeInspectionScopes.get(token)
  if (!controller || controller.signal.aborted) {
    return 'expired'
  }
  return controller.signal
}

export function getHookInspectionQueueStats(): { pending: number; activeScopes: number } {
  return { pending: hookInspectionSlots.pendingCount, activeScopes: activeInspectionScopes.size }
}

export function getApprovalHookReadStats(): {
  pending: number
  inFlightReads: number
  inFlightWaiters: number
} {
  let inFlightWaiters = 0
  for (const entry of inFlightOrcaYamlReads.values()) {
    inFlightWaiters += sharedPromiseSettlementWaiters(entry.promise).waiterCount
  }
  return {
    pending: approvalHookReadSlots.pendingCount,
    inFlightReads: inFlightOrcaYamlReads.size,
    inFlightWaiters
  }
}

async function attachToInFlightRead(
  entry: InFlightOrcaYamlRead,
  signal?: AbortSignal
): Promise<string> {
  throwIfSignalAborted(signal)
  entry.waiters += 1
  try {
    return await waitForPromiseWithSignal(entry.promise, signal)
  } finally {
    entry.waiters -= 1
    if (entry.waiters === 0 && !entry.settled) {
      entry.controller.abort()
    }
  }
}

function registerInFlightOrcaYamlRead(
  yamlPath: string,
  run: (signal: AbortSignal) => Promise<string>
): InFlightOrcaYamlRead {
  const controller = new AbortController()
  const entry: InFlightOrcaYamlRead = {
    controller,
    waiters: 0,
    settled: false,
    promise: Promise.resolve('')
  }
  const readPromise = run(controller.signal).finally(() => {
    entry.settled = true
    if (inFlightOrcaYamlReads.get(yamlPath) === entry) {
      inFlightOrcaYamlReads.delete(yamlPath)
    }
  })
  // Prevent unhandled rejections if every waiter aborts before the underlying native read settles.
  readPromise.catch(() => {})
  entry.promise = readPromise
  inFlightOrcaYamlReads.set(yamlPath, entry)
  return entry
}

/** Direct fresh bounded read for removal pin verification; independent of inspection semaphores. */
export function readWorkspaceHookText(repoPath: string, signal?: AbortSignal): Promise<string> {
  return readOrcaYamlText(orcaYamlPath(repoPath), signal)
}

/** Bounded, identity-coalesced read for approval pre-checks; registered before admission so cold bursts share one read. */
export function readApprovalWorkspaceHookText(
  repoPath: string,
  signal?: AbortSignal
): Promise<string> {
  throwIfSignalAborted(signal)
  const yamlPath = orcaYamlPath(repoPath)
  const existing = inFlightOrcaYamlReads.get(yamlPath)
  if (existing) {
    return attachToInFlightRead(existing, signal)
  }
  const entry = registerInFlightOrcaYamlRead(yamlPath, async (readSignal) => {
    const release = await approvalHookReadSlots.acquire(0, readSignal)
    try {
      return await readOrcaYamlText(yamlPath, readSignal)
    } finally {
      release()
    }
  })
  return attachToInFlightRead(entry, signal)
}

async function readOrcaYamlText(yamlPath: string, signal?: AbortSignal): Promise<string> {
  const { buffer } = await readNodeFileWithinLimit(yamlPath, MAX_ORCA_YAML_BYTES, {
    regularFileOnly: true,
    signal
  })
  return buffer.toString('utf-8')
}

export async function inspectWorkspaceHooks(
  repo: Pick<WorkspaceHookOwner, 'path' | 'kind'>,
  background?: boolean,
  signal?: AbortSignal
) {
  if (signal?.aborted) {
    return ABORTED_HOOK_INSPECTION
  }
  let release: () => void
  try {
    release = await hookInspectionSlots.acquire(background ? 1 : 0, signal)
  } catch {
    return ABORTED_HOOK_INSPECTION
  }
  let startedRead: InFlightOrcaYamlRead | undefined
  try {
    if (signal?.aborted) {
      return ABORTED_HOOK_INSPECTION
    }
    // A distro can stop while this inspection waits for a slot.
    const blocked = background ? await blockedWslDistroForPath(repo.path) : null
    if (signal?.aborted) {
      return ABORTED_HOOK_INSPECTION
    }
    if (blocked) {
      return {
        status: 'error' as const,
        hasHooks: false,
        hooks: null,
        mayNeedUpdate: false,
        unavailable:
          blocked.state === 'stopped'
            ? ('wsl-distro-stopped' as const)
            : ('wsl-distro-unverifiable' as const)
      }
    }
    const read = await readWorkspaceHookConfig(repo, signal, (entry) => {
      startedRead = entry
    })
    return read ? { status: 'ok' as const, ...read } : ABORTED_HOOK_INSPECTION
  } finally {
    if (startedRead && !startedRead.settled) {
      // Keep the slot charged until both fallback access() and any started native read settle.
      void startedRead.promise.then(release, release)
    } else {
      release()
    }
  }
}

async function readWorkspaceHookConfig(
  repo: Pick<WorkspaceHookOwner, 'path' | 'kind'>,
  signal: AbortSignal | undefined,
  onStartRead: (entry: InFlightOrcaYamlRead) => void
) {
  const yamlPath = orcaYamlPath(repo.path)
  let content: string
  let entry: InFlightOrcaYamlRead | undefined
  try {
    entry = inFlightOrcaYamlReads.get(yamlPath)
    if (!entry) {
      entry = registerInFlightOrcaYamlRead(yamlPath, (readSignal) =>
        readOrcaYamlText(yamlPath, readSignal)
      )
      onStartRead(entry)
    } else if (entry.controller.signal.aborted) {
      return null
    }
    content = await attachToInFlightRead(entry, signal)
  } catch (error) {
    if (signal?.aborted || entry?.controller.signal.aborted) {
      return null
    }
    const hasHooks =
      !isDefinitiveAbsence(error) &&
      (await access(yamlPath).then(
        () => true,
        () => false
      ))
    return signal?.aborted ? null : { hasHooks, hooks: null, mayNeedUpdate: false }
  }
  if (signal?.aborted) {
    return null
  }
  const hooks = scopeHooksToRepoKind(repo, parseOrcaYaml(content))
  return {
    hasHooks: true,
    hooks,
    mayNeedUpdate: !hooks && hasUnrecognizedOrcaYamlKeys(content)
  }
}
