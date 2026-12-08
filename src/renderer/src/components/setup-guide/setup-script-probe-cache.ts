import {
  getRepoDialableSshTargetId,
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import { checkRuntimeHooks, type HookCheckResult } from '@/runtime/repo-hooks/runtime-hooks-client'
import { hasEffectiveSetupCommand } from '@/runtime/repo-hooks/setup-script-status'
import {
  INITIAL_SETUP_SCRIPT_PROBE_STATE,
  type SetupScriptProbeState
} from './setup-guide-progress-readiness'

const EMPTY_HOOK_CHECK_RESULT: HookCheckResult = {
  hasHooks: false,
  hooks: null,
  mayNeedUpdate: false
}

// Share bounded probe results and single-flight probe runs across mounted checklist consumers.
const setupScriptProbeCacheListeners = new Set<() => void>()
let setupScriptProbeCache = INITIAL_SETUP_SCRIPT_PROBE_STATE
let activeProbeSignature: string | null = null
let activeProbeRunId = 0
let activeProbeTimeoutId: ReturnType<typeof setTimeout> | null = null

export function readSetupScriptProbeCache(): SetupScriptProbeState {
  return setupScriptProbeCache
}

export function subscribeSetupScriptProbeCache(listener: () => void): () => void {
  setupScriptProbeCacheListeners.add(listener)
  return () => {
    setupScriptProbeCacheListeners.delete(listener)
  }
}

export function setSetupScriptProbeCache(next: SetupScriptProbeState): void {
  if (
    setupScriptProbeCache.signature === next.signature &&
    setupScriptProbeCache.ready === next.ready &&
    setupScriptProbeCache.hasSetupScript === next.hasSetupScript
  ) {
    return
  }
  setupScriptProbeCache = next
  for (const listener of setupScriptProbeCacheListeners) {
    listener()
  }
}

export function resetSetupScriptProbeCacheForTests(): void {
  if (activeProbeTimeoutId !== null) {
    clearTimeout(activeProbeTimeoutId)
    activeProbeTimeoutId = null
  }
  activeProbeSignature = null
  activeProbeRunId += 1
  setupScriptProbeCache = INITIAL_SETUP_SCRIPT_PROBE_STATE
}

/** Run at most one shared setup-script probe per signature across all mounted consumers in a window. */
export function ensureSetupScriptProbe(
  signature: string,
  orderedGitRepos: readonly Repo[],
  settleTimeoutMs: number,
  options: { refresh?: boolean } = {}
): void {
  if (activeProbeSignature === signature) {
    return
  }
  if (
    !options.refresh &&
    setupScriptProbeCache.signature === signature &&
    setupScriptProbeCache.ready
  ) {
    return
  }
  if (activeProbeTimeoutId !== null) {
    clearTimeout(activeProbeTimeoutId)
    activeProbeTimeoutId = null
  }
  activeProbeSignature = signature
  const runId = ++activeProbeRunId

  // Inline local setup commands on non-runtime hosts require no hooks:check IPC.
  for (const repo of orderedGitRepos) {
    const hostKind = parseExecutionHostId(getRepoExecutionHostId(repo))?.kind
    if (hostKind !== 'runtime' && hasEffectiveSetupCommand(repo, EMPTY_HOOK_CHECK_RESULT)) {
      activeProbeSignature = null
      setSetupScriptProbeCache({ signature, ready: true, hasSetupScript: true })
      return
    }
  }

  // Dialable SSH repos always return error/no-hooks from hooks:check; skip probing them.
  const probeableRepos = orderedGitRepos.filter((repo) => !getRepoDialableSshTargetId(repo))
  if (probeableRepos.length === 0) {
    activeProbeSignature = null
    setSetupScriptProbeCache({ signature, ready: true, hasSetupScript: false })
    return
  }

  const settle = (hasSetupScript: boolean): void => {
    if (activeProbeRunId !== runId) {
      return
    }
    if (activeProbeTimeoutId !== null) {
      clearTimeout(activeProbeTimeoutId)
      activeProbeTimeoutId = null
    }
    activeProbeSignature = null
    setSetupScriptProbeCache({ signature, ready: true, hasSetupScript })
  }

  // Bound SSH/runtime setup probes so a wedged read cannot hide the checklist forever.
  // Keep runId active so a late positive response still upgrades the cache, while clearing activeProbeSignature to allow a manual refresh retry.
  activeProbeTimeoutId = setTimeout(() => {
    if (activeProbeRunId !== runId) {
      return
    }
    activeProbeTimeoutId = null
    activeProbeSignature = null
    setSetupScriptProbeCache({ signature, ready: true, hasSetupScript: false })
  }, settleTimeoutMs)

  void (async () => {
    for (const repo of probeableRepos) {
      if (activeProbeRunId !== runId) {
        return
      }
      const hooksResult = await checkRuntimeHooks(getRepoExecutionHostId(repo), repo.id, {
        background: true
      }).catch(() => null)
      if (activeProbeRunId !== runId) {
        return
      }
      if (hooksResult && hasEffectiveSetupCommand(repo, hooksResult)) {
        settle(true)
        return
      }
    }
    settle(false)
  })()
}
