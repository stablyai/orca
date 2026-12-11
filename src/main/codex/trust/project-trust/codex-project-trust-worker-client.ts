import { join } from 'node:path'
import { WorkerThreadRequestQueue } from '../../../worker-threads/worker-thread-request-queue'
import { getOrcaUserDataPath } from '../../configuration/homes/codex-home-paths'
import {
  isCodexTrustConfigMutationBusy,
  runExclusivelyForCodexTrustConfig
} from '../toml/codex-trust-config-mutation-queue'
import { writeSharedSqliteHome } from '../../history/shared-store/codex-account-sqlite-home-config'
import { getGuardedOperationHeldPath } from '../../../filesystem/atomic-file-publication'
import { lstatIfPresent } from '../../../filesystem/merged-directory-link'
import { spawnCodexProjectTrustWorker } from './codex-project-trust-worker-spawn'
import { getAntigravityTrustLedgerPath } from '../../../agent-launch/trust/antigravity-workspace-trust-ownership'
import type {
  CodexHookPassWorkerRequest,
  CodexHookPassWorkerResult
} from '../../hooks/installation/codex-hook-pass-worker'
import type { CodexHookPassEffects } from '../../hooks/installation/codex-hook-install-effects'
import type { ObservedFileContent } from '../../../filesystem/file-content-observation'
import type {
  CodexProjectTrustWorkerFailure,
  CodexProjectTrustWorkerRequest,
  CodexProjectTrustWorkerResponse
} from './codex-project-trust-worker-protocol'

const LEDGER_FILE_NAME = 'codex-project-trust-created.json'
// Catches a stuck worker only; the 20 s launch deadline already lets launch continue without waiting.
const REQUEST_TIMEOUT_MS = 60_000
// Grants come in launch bursts; release the idle V8 isolate promptly.
const IDLE_TEARDOWN_MS = 10_000

let queue: WorkerThreadRequestQueue<
  CodexProjectTrustWorkerRequest,
  CodexProjectTrustWorkerResponse
> | null = null

function getQueue(): NonNullable<typeof queue> {
  queue ??= new WorkerThreadRequestQueue({
    factory: spawnCodexProjectTrustWorker,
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
  const error: Error & { code?: string } = new Error(failure.message)
  error.name = failure.name
  if (failure.code) {
    error.code = failure.code
  }
  return error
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

export function writeSharedSqliteHomeOffMain(
  accountHome: string,
  sqliteHome: string | null
): Promise<void> {
  const configPath = join(accountHome, 'config.toml')
  return runExclusivelyForCodexTrustConfig(configPath, async () => {
    try {
      await writeSharedSqliteHome(
        accountHome,
        sqliteHome,
        async (path, current, next) => {
          const response = await request((id) => ({
            id,
            kind: 'publishSqliteHome',
            configPath: path,
            current,
            next
          }))
          return response.published === true
        },
        recoverSqliteHomeIfHeld
      )
    } catch (error) {
      await recoverSqliteHomeIfHeld(configPath)
      throw error
    }
  })
}

export function deferCodexDaemonSocketGuardIfBusy(
  runtimeHomePath: string
): Promise<void> | undefined {
  const configPath = join(runtimeHomePath, 'config.toml')
  if (!isCodexTrustConfigMutationBusy(configPath)) {
    return undefined
  }
  return runExclusivelyForCodexTrustConfig(configPath, async () => {
    try {
      await request((id) => ({ id, kind: 'guardDaemonSocket', runtimeHomePath }))
    } catch (error) {
      console.warn('[codex-config] Failed to apply the Codex daemon socket guard:', error)
    }
  })
}

async function recoverSqliteHomeIfHeld(configPath: string): Promise<void> {
  if (await lstatIfPresent(getGuardedOperationHeldPath(configPath))) {
    await request((id) => ({ id, kind: 'recoverSqliteHome', configPath }))
  }
}

/** Call with every config's mutation lock held, in hook-installer order. */
export async function grantCodexProjectTrustOffMain(
  configFiles: readonly string[],
  workspacePath: string
): Promise<void> {
  await request((id, ledgerPath) => ({
    id,
    kind: 'grant',
    configFiles: [...configFiles],
    workspacePath,
    ledgerPath
  }))
}

/**
 * Removes every Orca-created project trust entry for `projectPath`, wherever
 * recorded. Never throws: removal rides the worktree-removal path, which must
 * not fail over a config file it cannot read — the record is kept so a later
 * pass retries. Resolves once every touched file has been written.
 */
export async function removeOrcaCreatedProjectTrustEntries(projectPath: string): Promise<void> {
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
    await runExclusivelyForCodexTrustConfig(configPath, async () => {
      try {
        await request((id, ledgerPath) => ({
          id,
          kind: 'removeOwned',
          configPath,
          projectPath,
          ledgerPath
        }))
      } catch (error) {
        console.warn('[codex-config] Failed to remove an Orca-created project trust entry:', error)
      }
    })
  }
}

/**
 * Removes the Antigravity `trustedWorkspaces` entries Orca created for `workspacePath`, on the
 * worker and inside the queue Antigravity grants use, so neither overwrites the other. Never throws.
 */
export function removeOrcaCreatedAntigravityTrustOffMain(workspacePath: string): Promise<void> {
  const ledgerPath = getAntigravityTrustLedgerPath()
  return runExclusivelyForCodexTrustConfig(ledgerPath, async () => {
    try {
      await request((id) => ({ id, kind: 'removeAntigravityOwned', workspacePath, ledgerPath }))
    } catch (error) {
      console.warn('[antigravity-trust] Failed to remove an Orca-created trust entry:', error)
    }
  })
}
