import { join } from 'node:path'
import type { ServeOrcaAppArgs } from '../../../../shared/remote-runtime/serve-supervisor/orcad-serve-argv'
import { findBundledWebClientRoot } from '../../../../shared/web-client/bundled-web-client-root'
import {
  initOrcadHeldFenceTokenFile,
  ORCAD_HELD_FENCE_TOKENS_FILE_NAME
} from '../../../../main/managed-server/activation/orcad-held-fence-tokens'
import { createLocalOrcadHostTransport } from '../../../../main/managed-server/install/orcad-local-host-transport'
import { getRemoteHostPlatform } from '../../../../main/ssh/remote-host/ssh-remote-platform'
import { findAppSpeechRecognizerDir } from '../../app-launch/serve-speech-recognizer'
import { stripElectronRunAsNode } from '../../orca-app-executable'
import { lastServeChildPid } from '../supervision/serve-supervised-stop'
import { executeSupervisedOrcadCutover } from './serve-orcad-activation'
import {
  recoverInterruptedSupervisorActivation,
  reexecSupervisorForActiveSlot,
  resolveSupervisedOrcadSlot
} from './serve-orcad-slot-selection'

export type SupervisedOrcadCutoverResult =
  | { kind: 'none' }
  | { kind: 'activated'; runChild: () => Promise<number> }
  | { kind: 'rolled-back' }
  | { kind: 'interrupted' }
  | { kind: 'fenced'; reason: string }

export type SupervisedOrcadUpdate = {
  prepareStart: (isStopped: () => boolean) => Promise<'ready' | 'fenced'>
  handlePendingActivation: (
    exitCode: number,
    isStopped: () => boolean,
    childPid?: number | null
  ) => Promise<SupervisedOrcadCutoverResult>
}

export async function resolveSupervisedOrcadCutoverOutcome(
  orcadUpdate: SupervisedOrcadUpdate,
  exitCode: number,
  isStopped: () => boolean,
  log: (line: string) => void,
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
    return 'retry'
  }
  return cutover.kind === 'activated' ? cutover.runChild : 'none'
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
      if (recovery === 'fenced' || isStopped()) {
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
