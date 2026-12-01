import { join } from 'node:path'
import type { ServeOrcaAppArgs } from '../../../../shared/remote-runtime/serve-supervisor/orcad-serve-argv'
import { findBundledWebClientRoot } from '../../../../shared/web-client/bundled-web-client-root'
import {
  createLocalOrcadHostTransport,
  getRemoteHostPlatform,
  initOrcadHeldFenceTokenFile,
  ORCAD_HELD_FENCE_TOKENS_FILE_NAME
} from '../../../../main/managed-server/orcad-serve-update-runtime'
import { findAppSpeechRecognizerDir } from '../../app-launch/serve-speech-recognizer'
import { stripElectronRunAsNode } from '../../orca-app-executable'
import { lastServeChildPid } from '../supervision/serve-supervised-stop'
import { standbyDelayMs } from '../supervision/serve-supervisor-brake'
import { executeSupervisedOrcadCutover } from './serve-orcad-activation'
import {
  recoverInterruptedSupervisorActivation,
  reexecSupervisorForActiveSlot,
  resolveSupervisedOrcadSlot
} from './serve-orcad-slot-selection'

export type SupervisedOrcadCutoverResult =
  | { kind: 'none' }
  | { kind: 'activated'; runChild: () => Promise<number> }
  | { kind: 'rolled-back'; runPostRollbackGc?: (signal?: AbortSignal) => Promise<void> }
  | { kind: 'interrupted' }
  | { kind: 'fenced'; reason: string }

export type SupervisedOrcadUpdate = {
  prepareStart: (isStopped: () => boolean) => Promise<'ready' | 'pending' | 'fenced'>
  handlePendingActivation: (
    exitCode: number,
    isStopped: () => boolean,
    childPid?: number | null
  ) => Promise<SupervisedOrcadCutoverResult>
}

export async function waitForOrcadUpdateReady(
  orcadUpdate: SupervisedOrcadUpdate | null | undefined,
  isStopped: () => boolean,
  sleep: (ms: number) => Promise<void>,
  log: (line: string) => void,
  random: () => number
): Promise<'ready' | 'stop'> {
  if (!orcadUpdate) {
    return 'ready'
  }
  let pendingAttempt = 0
  while (!isStopped()) {
    const state = await orcadUpdate.prepareStart(isStopped)
    if (state === 'ready') {
      return 'ready'
    }
    if (state === 'fenced') {
      return 'stop'
    }
    // Temporary contention (fresh fence from a crashed supervisor) retries until reclaim instead of exiting 0.
    const delayMs = standbyDelayMs(pendingAttempt++, random)
    log(
      `[serve] Activation recovery is waiting for the previous activation fence to clear; retrying in ${Math.round(delayMs / 1000)}s.`
    )
    await sleep(delayMs)
  }
  return 'stop'
}

export async function resolveSupervisedOrcadCutoverOutcome(
  orcadUpdate: SupervisedOrcadUpdate,
  exitCode: number,
  isStopped: () => boolean,
  log: (line: string) => void,
  onActivated?: () => void,
  onRolledBack?: (runPostRollbackGc?: (signal?: AbortSignal) => Promise<void>) => void,
  childPid: number | null = lastServeChildPid()
): Promise<'none' | 'stop' | 'retry' | (() => Promise<number>)> {
  const cutover = await orcadUpdate.handlePendingActivation(exitCode, isStopped, childPid)
  if (cutover.kind === 'interrupted') {
    return 'stop'
  }
  if (cutover.kind === 'fenced') {
    log(`[serve] Stopping supervision: ${cutover.reason}`)
    return 'stop'
  }
  if (cutover.kind === 'rolled-back') {
    onRolledBack?.(cutover.runPostRollbackGc)
    return 'retry'
  }
  if (cutover.kind === 'activated') {
    onActivated?.()
    return cutover.runChild
  }
  return 'none'
}

export function createSupervisedOrcadServiceHooks(
  orcadUpdate: SupervisedOrcadUpdate,
  hooks: {
    isStopped: () => boolean
    sleep: (ms: number) => Promise<void>
    log: (line: string) => void
    random: () => number
    onActivated: () => void
  }
): {
  waitBootReady: () => Promise<boolean>
  handleExit: (exitCode: number) => Promise<'none' | 'stop' | 'retry' | (() => Promise<number>)>
  onIncumbentStarted: () => void
  cancelMaintenance: () => void
} {
  let pendingPostRollbackGc: ((signal?: AbortSignal) => Promise<void>) | null = null
  let activePostRollbackGc: Promise<void> | null = null
  let maintenanceAbort = new AbortController()

  const schedulePendingPostRollbackGc = (): void => {
    if (hooks.isStopped() || !pendingPostRollbackGc || activePostRollbackGc) {
      return
    }
    const run = pendingPostRollbackGc
    pendingPostRollbackGc = null
    const signal = maintenanceAbort.signal
    activePostRollbackGc = Promise.resolve()
      .then(() => run(signal))
      .catch(() => undefined)
      .finally(() => {
        activePostRollbackGc = null
        if (pendingPostRollbackGc && !hooks.isStopped()) {
          schedulePendingPostRollbackGc()
        }
      })
  }

  return {
    waitBootReady: async () =>
      (await waitForOrcadUpdateReady(
        orcadUpdate,
        hooks.isStopped,
        hooks.sleep,
        hooks.log,
        hooks.random
      )) === 'ready',
    handleExit: (exitCode) =>
      resolveSupervisedOrcadCutoverOutcome(
        orcadUpdate,
        exitCode,
        hooks.isStopped,
        hooks.log,
        hooks.onActivated,
        (runPostRollbackGc) => {
          pendingPostRollbackGc = runPostRollbackGc ?? null
        }
      ),
    onIncumbentStarted: schedulePendingPostRollbackGc,
    cancelMaintenance: () => {
      pendingPostRollbackGc = null
      maintenanceAbort.abort(new Error('Supervisor stopped.'))
      maintenanceAbort = new AbortController()
    }
  }
}

export function createSupervisedOrcadUpdate(options: {
  appRoot: string
  userDataPath: string
  args: ServeOrcaAppArgs
}): SupervisedOrcadUpdate | null {
  if (process.platform !== 'linux' || (process.arch !== 'x64' && process.arch !== 'arm64')) {
    return null
  }
  initOrcadHeldFenceTokenFile(join(options.userDataPath, ORCAD_HELD_FENCE_TOKENS_FILE_NAME))
  const conn = createLocalOrcadHostTransport()
  const host = getRemoteHostPlatform(process.arch === 'arm64' ? 'linux-arm64' : 'linux-x64')
  const baseEnv = stripElectronRunAsNode(process.env)
  const webClientRoot = findBundledWebClientRoot(options.appRoot)
  const speechRecognizerDir = findAppSpeechRecognizerDir(options.appRoot)
  const log = (line: string): void => {
    process.stderr.write(`${line}\n`)
  }
  return {
    prepareStart: async (isStopped) => {
      const recovery = await recoverInterruptedSupervisorActivation({
        appRoot: options.appRoot,
        userDataPath: options.userDataPath,
        conn,
        host,
        log
      })
      if (recovery !== 'ready' || isStopped()) {
        return recovery
      }
      const activeSlot = await resolveSupervisedOrcadSlot({
        appRoot: options.appRoot,
        userDataPath: options.userDataPath,
        conn,
        host,
        log
      })
      if (activeSlot && !isStopped()) {
        await reexecSupervisorForActiveSlot({ activeSlot, baseAppRoot: options.appRoot, log })
      }
      return 'ready'
    },
    handlePendingActivation: (exitCode, isStopped, childPid) =>
      executeSupervisedOrcadCutover({
        ...options,
        baseEnv,
        webClientRoot,
        speechRecognizerDir,
        exitCode,
        childPid,
        isStopped,
        conn,
        host,
        log
      })
  }
}
