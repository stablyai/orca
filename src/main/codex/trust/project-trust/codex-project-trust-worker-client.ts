import { getLaunchEnvValue } from '../../configuration/homes/codex-real-home-path'
import { join } from 'node:path'
import { WorkerThreadRequestQueue } from '../../../worker-threads/worker-thread-request-queue'
import { getOrcaUserDataPath } from '../../configuration/homes/codex-home-paths'
import { runExclusivelyForCodexTrustConfig } from '../toml/codex-trust-config-mutation-queue'
import { spawnCodexProjectTrustWorker } from './codex-project-trust-worker-spawn'
import {
  wslDistroForPath,
  wslStopTripwireForPath
} from '../../../wsl/filesystem/wsl-unc-access-gate'
import { outsideWslUserAct } from '../../../wsl/discovery/wsl-user-act-scope'
import {
  blockedWslDistroForPath,
  WSL_UNC_RUNNING_LEASE_MS
} from '../../../wsl/filesystem/wsl-path-blocked-distro'
import { getAntigravityTrustLedgerPath } from '../../../agent-launch/trust/antigravity-workspace-trust-ownership'
import type {
  CodexHookPassWorkerRequest,
  CodexHookPassWorkerResult
} from '../../hooks/installation/codex-hook-pass-worker'
import type { CodexHookPassEffects } from '../../hooks/installation/codex-hook-install-effects'
import type { ObservedFileContent } from '../../../filesystem/file-content-observation'
import type {
  NamedCodexHomeGuard,
  CodexProjectTrustWorkerFailure,
  CodexProjectTrustWorkerRequest,
  CodexProjectTrustWorkerResponse
} from './codex-project-trust-worker-protocol'

const LEDGER_FILE_NAME = 'codex-project-trust-created.json'
// Catches a stuck worker only; the 20 s launch deadline already lets launch continue without waiting.
const REQUEST_TIMEOUT_MS = 60_000
// Grants come in launch bursts; release the idle V8 isolate promptly.
const IDLE_TEARDOWN_MS = 10_000

// The callback stays on the host. Only the account and home evidence cross the worker boundary.
const dispatchChecks = new WeakMap<
  NamedCodexHomeGuard | CodexProjectTrustWorkerRequest,
  () => void | boolean
>()

export function guardCodexHomeWrites(
  guard: NamedCodexHomeGuard,
  check: () => void
): NamedCodexHomeGuard {
  dispatchChecks.set(guard, check)
  return guard
}

// Homes of accounts removed in this run; account ids are never reused.
const removedHomes = new Set<string>()

export function isRemovedCodexHome(home: string): boolean {
  return removedHomes.has(home)
}

function stillWanted(request: CodexProjectTrustWorkerRequest): boolean {
  if (request.kind === 'hookPass' && isRemovedCodexHome(request.runtimeHomePath)) {
    return false
  }
  try {
    const key = 'guard' in request && request.guard ? request.guard : request
    return dispatchChecks.get(key)?.() !== false
  } catch {
    return false
  }
}

let queue: WorkerThreadRequestQueue<
  CodexProjectTrustWorkerRequest,
  CodexProjectTrustWorkerResponse
> | null = null

function getQueue(): NonNullable<typeof queue> {
  queue ??= new WorkerThreadRequestQueue({
    factory: spawnCodexProjectTrustWorker,
    stillWanted,
    idleTeardownMs: IDLE_TEARDOWN_MS,
    maxConsecutiveDeaths: 2,
    // A timed-out worker can still be mid-write; never start a second ledger writer beside it.
    awaitRetirement: true,
    createUnavailableError: (message) =>
      new Error(`Codex project trust worker unavailable: ${message}`),
    describeTimeout: (ms) => `Codex project trust worker timed out after ${ms}ms`,
    describeExit: (code) => `Codex project trust worker exited with code ${code}`,
    describeCrashLoop: (error) => `Codex project trust worker crashed repeatedly: ${error}`,
    onUnavailable: (error) =>
      console.warn('[codex-config] Project trust worker unavailable:', error)
  })
  return queue
}

function toError(failure: CodexProjectTrustWorkerFailure): Error {
  return Object.assign(new Error(failure.message), failure)
}

async function request(
  build: (id: number, ledgerPath: string) => CodexProjectTrustWorkerRequest
): Promise<Extract<CodexProjectTrustWorkerResponse, { ok: true }>> {
  const ledgerPath = join(getOrcaUserDataPath(), LEDGER_FILE_NAME)
  const active = getQueue()
  let response: CodexProjectTrustWorkerResponse
  try {
    response = await active.dispatch((id) => build(id, ledgerPath), REQUEST_TIMEOUT_MS)
  } catch (error) {
    // Why: a stopped worker may still finish a rename; callers hold config locks until it has exited.
    await active.retired().catch(() => {})
    throw error
  }
  if (!response.ok) {
    throw toError(response.error)
  }
  return response
}

export type CodexHookPassOutcome = {
  config?: { value: boolean } | { error: Error }
  effects?: CodexHookPassEffects
  effectsError?: Error
  observation?: { matches: boolean; files: ObservedFileContent[] }
}

/**
 * Runs a hook pass's file effects on the same queue as trust grants, so they never overlap.
 * Call with the runtime-before-system lanes held; rejects only after a failed worker has exited.
 */
export async function runCodexHookPassOnTrustWorker(
  pass: CodexHookPassWorkerRequest
): Promise<CodexHookPassOutcome> {
  const response = await request((id) => ({ id, kind: 'hookPass', ...pass }))
  const result: CodexHookPassWorkerResult = response.hookPass ?? {}
  return {
    effects: result.effects,
    observation: result.observation,
    ...(result.effectsError ? { effectsError: toError(result.effectsError) } : {}),
    ...(result.config
      ? {
          config: 'error' in result.config ? { error: toError(result.config.error) } : result.config
        }
      : {})
  }
}

/** Call with every config's mutation lock held, in hook-installer order. */
export async function grantCodexProjectTrustOffMain(
  configFiles: readonly string[],
  workspacePath: string,
  directoryId?: string
): Promise<void> {
  await request((id, ledgerPath) => ({
    id,
    kind: 'grant',
    directoryId,
    configFiles: [...configFiles],
    workspacePath,
    ledgerPath
  }))
}

export type CheckoutRemovalGuard = {
  checkoutPath: string
  startedAt: number
  check: () => void
  sameOwner: () => boolean
}

// A drive checkout can have settings in a different, stopped WSL distribution.
async function removeIfCurrent(
  path: string,
  guard: CheckoutRemovalGuard | undefined,
  build: Parameters<typeof request>[0],
  lockPath = path
): Promise<void> {
  const remove = (makeRequest: typeof build) =>
    runExclusivelyForCodexTrustConfig(lockPath, () => request(makeRequest))
  // Only the extra cleanup after a failed removal needs a background WSL probe.
  if (!guard) {
    await remove(build)
    return
  }
  const check = wslStopTripwireForPath(path)
  // Reuse one running-list read across configs, never one from before this cleanup.
  const now = performance.now()
  const refresh = now - guard.startedAt >= WSL_UNC_RUNNING_LEASE_MS
  const since = refresh ? now : guard.startedAt
  const leaseMs = now - since
  if (
    (await blockedWslDistroForPath(path, null, { leaseMs })) ||
    (refresh &&
      (await blockedWslDistroForPath(guard.checkoutPath, null, {
        leaseMs: performance.now() - since
      })))
  ) {
    return
  }
  if (refresh) {
    guard.startedAt = Math.max(guard.startedAt, since)
  }
  const expiresAt =
    wslDistroForPath(path) || wslDistroForPath(guard.checkoutPath)
      ? since + WSL_UNC_RUNNING_LEASE_MS
      : Infinity
  const absentCheckout = { path: guard.checkoutPath, expiresAt }
  await remove((id, ledgerPath) => {
    const removal = { ...build(id, ledgerPath), absentCheckout }
    dispatchChecks.set(removal, () =>
      outsideWslUserAct(() => {
        check()
        guard.check()
        return performance.now() < expiresAt && guard.sameOwner()
      })
    )
    return removal
  })
}

/**
 * Removes every Orca-created project trust entry for `projectPath`, wherever
 * recorded. Never throws: removal rides the worktree-removal path, which must
 * not fail over a config file it cannot read — the record is kept so a later
 * pass retries. Resolves once every touched file has been written.
 */
export async function removeOrcaCreatedProjectTrustEntries(
  projectPath: string,
  guard?: CheckoutRemovalGuard
): Promise<void> {
  let configFiles: string[]
  try {
    const listed = await request((id, ledgerPath) => ({
      id,
      kind: 'listOwnedConfigs',
      projectPath,
      ledgerPath
    }))
    configFiles = listed.configFiles ?? []
  } catch (error) {
    console.warn('[codex-config] Failed to read Orca-created project trust ownership:', error)
    return
  }
  // Why: one lock at a time; nesting in ledger order could deadlock against installer order.
  for (const configPath of configFiles) {
    try {
      await removeIfCurrent(configPath, guard, (id, ledgerPath) => ({
        id,
        kind: 'removeOwned',
        configPath,
        projectPath,
        ledgerPath
      }))
    } catch (error) {
      console.warn('[codex-config] Failed to remove an Orca-created project trust entry:', error)
    }
  }
}

/**
 * Removes the Antigravity `trustedWorkspaces` entries Orca created for `workspacePath`, on the
 * worker and inside the queue Antigravity grants use, so neither overwrites the other. Never throws.
 */
export function removeOrcaCreatedAntigravityTrustOffMain(
  workspacePath: string,
  guard?: CheckoutRemovalGuard
): Promise<void> {
  const ledgerPath = getAntigravityTrustLedgerPath()
  const cleanup = async () => {
    let settingsFiles: string[]
    try {
      const listed = await request((id) => ({
        id,
        kind: 'listAntigravityOwned',
        workspacePath,
        ledgerPath
      }))
      settingsFiles = listed.configFiles ?? []
    } catch (error) {
      console.warn('[antigravity-trust] Failed to list owned settings:', error)
      return
    }
    for (const settingsPath of settingsFiles) {
      try {
        await removeIfCurrent(
          settingsPath,
          guard,
          (id) => ({
            id,
            kind: 'removeAntigravityOwned',
            workspacePath,
            ledgerPath,
            settingsPath
          }),
          ledgerPath
        )
      } catch (error) {
        console.warn('[antigravity-trust] Failed to remove an Orca-created trust entry:', error)
      }
    }
  }
  // A stopped distro must not hold up launches while we check the guarded cleanup.
  return guard ? cleanup() : runExclusivelyForCodexTrustConfig(ledgerPath, cleanup)
}

export async function codexHomeOverrideOffMain(
  launchEnv: NodeJS.ProcessEnv = {}
): Promise<boolean> {
  const env: NodeJS.ProcessEnv = {}
  for (const key of [
    'CODEX_HOME',
    'ORCA_CODEX_HOME',
    'HOME',
    'USERPROFILE',
    'SHELL',
    'XDG_CONFIG_HOME'
  ] as const) {
    env[key] = getLaunchEnvValue(launchEnv, key, process.platform)
  }
  const response = await request((id) => ({ id, kind: 'homeOverride', env }))
  return response.homeOverride !== false
}

/** Refuses new launch writes to a removed account's home, then waits for the one that may be running. */
export async function endCodexHomeWrites(home: string): Promise<void> {
  removedHomes.add(home)
  if (queue?.isBusy || queue?.isRetiring) {
    // The worker takes one request at a time; a failed one settles only after the worker has exited.
    await request((id) => ({ id, kind: 'idle' })).catch(() => {})
  }
}

export async function mirrorCodexResourcesOffMain(guard: NamedCodexHomeGuard): Promise<void> {
  await request((id) => ({ id, kind: 'mirrorResources', guard }))
}
