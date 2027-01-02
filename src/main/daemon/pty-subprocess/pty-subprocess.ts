import { randomUUID } from 'node:crypto'
import type { PtyCellSize } from '../../../shared/terminal/pty/pty-cell-size'
import {
  classifyStorageAdmissionLaunch,
  collectExplicitEnvKeys,
  collectKnownOutputDestinations,
  currentExecutionIdentity,
  isHostStorageAdmissionConfiguredSync,
  mergeCanonicalEnvPatch,
  resolvePlanAgentId,
  type StorageAdmissionPlan
} from '../../storage-admission'
import type { PtyCreationDisposition } from '../../../shared/terminal/pty/lifecycle/pty-creation-disposition'
import { TerminalCreationWork } from '../terminal-host/terminal-creation-work'
import type { SubprocessHandle } from '../sessions/session-subprocess-handle'
import { normalizePtySize } from '../protocol/daemon-pty-size'
import { TerminalAttachCanceledError } from '../protocol/daemon-errors'
import { createDaemonPtyEnvironment } from './spawn-environment'
import { isInheritedVsCodeGitAskpassDead } from '../../pty/shell-startup/vscode-git-askpass-env'
import { createPtyShellLaunchPlan } from './shell-launch-plan'
import { spawnNativeDaemonPty, type SpawnedDaemonPty } from './native-pty-spawn'
import {
  formatPtySpawnError,
  preflightPtySpawn,
  preflightPtySpawnHealth,
  runPtySpawnHealthProbe
} from './spawn-preflight'
import { createDaemonPtySubprocessHandle } from './subprocess-handle'
import { windowsAttemptStartupCommand } from '../../providers/shell-launch/windows/shell-fallback-chain'
import { noteTerminalRuntimeReleaseUser } from '../../node-runtime/managed-runtime-release-users'
import type { StartupCommandDelivery } from '../../../shared/agent-launch/startup/codex-startup-delivery'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'

const PTY_SPAWN_HEALTH_RETRY_ATTEMPTS = 2

export type PtySubprocessOptions = {
  sessionId: string
  cols: number
  rows: number
  cell?: PtyCellSize
  cwd?: string
  env?: Record<string, string>
  envToDelete?: string[]
  command?: string
  startupCommandDelivery?: StartupCommandDelivery
  launchAgent?: TuiAgent
  shellOverride?: string
  /** Unix interactive profile args are ignored for command and agent launches. */
  terminalShellArgs?: string[]
  terminalWindowsWslDistro?: string | null
  terminalWindowsPowerShellImplementation?: 'auto' | 'powershell.exe' | 'pwsh.exe'
  onCreationDisposition?: (disposition: PtyCreationDisposition) => void
  assertCreateAllowed?: () => void
  isCanceled?: () => boolean
  /** Aborts in-progress cwd validation; `isCanceled` is only polled between steps. */
  cancelSignal?: AbortSignal
  onMacosTccSpawnStrategy?: (strategy: 'wrapped' | 'direct') => void
  /** Internal host-local attempt binding for retry reuse when storage admission is enabled. */
  storageAdmissionAttemptId?: string
  storageAdmissionDeadlineMs?: number
  /** Affirmative trusted runtime intent; never inferred from caller env or shell args. */
  isManagedWorkspace?: boolean
  isResumeOrRestore?: boolean
  trustedRecoveryShell?: boolean
}

export async function checkPtySpawnHealth(): Promise<void> {
  if (!(await preflightPtySpawnHealth())) {
    return
  }
  let lastError: unknown
  for (let attempt = 1; attempt <= PTY_SPAWN_HEALTH_RETRY_ATTEMPTS; attempt++) {
    try {
      await runPtySpawnHealthProbe()
      return
    } catch (error) {
      lastError = error
      if (attempt < PTY_SPAWN_HEALTH_RETRY_ATTEMPTS) {
        console.warn(
          `[daemon] PTY spawn health probe attempt ${attempt} failed; retrying`,
          error instanceof Error ? error.message : error
        )
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError))
}

/** Plan first so validation uses the host or WSL cwd that spawn will actually use. */
export async function createPtySubprocess(opts: PtySubprocessOptions): Promise<SubprocessHandle> {
  const work = new TerminalCreationWork()
  try {
    const size = normalizePtySize(opts.cols, opts.rows)
    let env = createDaemonPtyEnvironment(opts, await isInheritedVsCodeGitAskpassDead())
    const launch = createPtyShellLaunchPlan(opts, env)

    // Never infer recovery from missing fields; absent or ambiguous intent defaults to managed-workspace.
    const isManagedWorkspace =
      opts.isManagedWorkspace === true || Boolean(opts.launchAgent || opts.command?.trim())
    const isResumeOrRestore = opts.isResumeOrRestore === true
    const trustedRecoveryShell = opts.trustedRecoveryShell === true

    const storagePlan: StorageAdmissionPlan | undefined =
      opts.storageAdmissionDeadlineMs !== undefined || isHostStorageAdmissionConfiguredSync()
        ? {
            attemptId: opts.storageAdmissionAttemptId ?? `${opts.sessionId}:${randomUUID()}`,
            targetHost: 'local',
            executionIdentity: currentExecutionIdentity('local'),
            launchClass: classifyStorageAdmissionLaunch({
              launchAgent: opts.launchAgent,
              command: opts.command,
              shellArgs: opts.terminalShellArgs,
              isManagedWorkspace,
              isResumeOrRestore,
              trustedRecoveryShell
            }),
            route: 'pty-preflight',
            agent: resolvePlanAgentId(
              opts.launchAgent ?? launch.startupAgentRecognition?.agent,
              'shell'
            ),
            cwd: launch.spawnCwd,
            outputDestinations: collectKnownOutputDestinations(
              launch.spawnCwd,
              env,
              collectExplicitEnvKeys(opts.env, opts.envToDelete)
            )
          }
        : undefined

    const storageAdmissionDecision = await preflightPtySpawn({
      validationCwd: launch.validationCwd,
      cwdWasExplicit: opts.cwd !== undefined,
      sessionId: opts.sessionId,
      ...(storagePlan ? { storageAdmission: storagePlan } : {}),
      ...(opts.storageAdmissionDeadlineMs !== undefined
        ? { storageAdmissionOptions: { deadlineMs: opts.storageAdmissionDeadlineMs } }
        : {}),
      ...(opts.cancelSignal ? { signal: opts.cancelSignal } : {})
    })
    if (opts.isCanceled?.()) {
      throw new TerminalAttachCanceledError(opts.sessionId)
    }

    const effectiveSpawnCwd =
      storageAdmissionDecision?.status === 'admitted'
        ? storageAdmissionDecision.canonicalCwd
        : launch.spawnCwd
    if (storageAdmissionDecision?.status === 'admitted') {
      env = mergeCanonicalEnvPatch(env, storageAdmissionDecision.envPatch) as Record<string, string>
    }
    const effectiveFallbackAttempts =
      storageAdmissionDecision?.status === 'admitted'
        ? launch.windowsFallbackAttempts.map((attempt) => ({
            ...attempt,
            effectiveCwd: effectiveSpawnCwd
          }))
        : launch.windowsFallbackAttempts

    let spawned: SpawnedDaemonPty
    try {
      spawned = await spawnNativeDaemonPty({
        creationWork: work,
        assertCreateAllowed: opts.assertCreateAllowed,
        shellPath: launch.shellPath,
        shellArgs: launch.shellArgs,
        spawnCwd: effectiveSpawnCwd,
        env,
        cols: size.cols,
        rows: size.rows,
        cell: opts.cell,
        windowsFallbackAttempts: effectiveFallbackAttempts,
        // User-configured shell args can carry a command (`pwsh -Command ...`); never respawn those.
        primaryArgsRespawnSafe:
          !launch.startupCommandDeliveredInShellArgs && !opts.terminalShellArgs?.length,
        onMacosTccSpawnStrategy: opts.onMacosTccSpawnStrategy,
        ...(storageAdmissionDecision && storagePlan
          ? { storageAdmissionDecision, storageAdmissionPlan: storagePlan }
          : {}),
        ...(opts.cancelSignal ? { signal: opts.cancelSignal } : {})
      })
    } catch (error) {
      // A cancel that lands while ConPTY's startup is awaited is a cancel, not a spawn failure.
      if (opts.cancelSignal?.aborted) {
        throw new TerminalAttachCanceledError(opts.sessionId)
      }
      if (process.platform === 'win32') {
        throw formatPtySpawnError(error, launch.shellPath, launch.spawnCwd)
      }
      throw error
    }

    // Recorded here too: the shell outlives an app that quits before writing its own record.
    noteTerminalRuntimeReleaseUser(
      env,
      [spawned.shellPath, ...launch.shellArgs],
      spawned.process.pid
    )
    const handle = createDaemonPtySubprocessHandle({
      process: spawned.process,
      physicalOwner: spawned.physicalOwner,
      shellPath: spawned.shellPath,
      spawnCwd: spawned.spawnCwd,
      env,
      startupCommandDeliveredInShellArgs:
        spawned.startupCommandDeliveredInShellArgs ?? launch.startupCommandDeliveredInShellArgs,
      reportsChildExitStatus: spawned.reportsChildExitStatus,
      requestedCwd: opts.cwd,
      sessionId: opts.sessionId,
      isAgent: Boolean(opts.launchAgent || launch.startupAgentRecognition),
      startupAgentRecognition: launch.startupAgentRecognition,
      // Claimed here, synchronously with the handle's own subscription, so no event falls between.
      ...(spawned.claimStartupEvents ? { startupEvents: spawned.claimStartupEvents() } : {})
    })
    const startupCommand = windowsAttemptStartupCommand(
      launch.windowsFallbackAttempts,
      spawned.shellPath
    )
    return startupCommand === undefined ? handle : { ...handle, startupCommand }
  } finally {
    await work.finish()
    opts.onCreationDisposition?.(await work.completion)
  }
}
