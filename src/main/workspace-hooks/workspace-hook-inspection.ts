import { randomUUID } from 'node:crypto'
import { access } from 'node:fs/promises'
import { PrioritySemaphore } from '../../shared/concurrency/priority-semaphore'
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
const activeInspectionScopes = new Map<string, AbortController>()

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

export async function readWorkspaceHookText(
  repoPath: string,
  signal?: AbortSignal
): Promise<string> {
  const release = await hookInspectionSlots.acquire(0, signal)
  try {
    return await readOrcaYamlText(orcaYamlPath(repoPath), signal)
  } finally {
    release()
  }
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
    const read = await readWorkspaceHookConfig(repo, signal)
    return read ? { status: 'ok' as const, ...read } : ABORTED_HOOK_INSPECTION
  } finally {
    release()
  }
}

async function readWorkspaceHookConfig(
  repo: Pick<WorkspaceHookOwner, 'path' | 'kind'>,
  signal?: AbortSignal
) {
  const yamlPath = orcaYamlPath(repo.path)
  let content: string
  try {
    content = await readOrcaYamlText(yamlPath, signal)
  } catch (error) {
    if (signal?.aborted) {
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
