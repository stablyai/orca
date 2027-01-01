import { dirname } from 'node:path'
import { spawnProcess } from '@orca/process-host'
import { forkProcess } from '@orca/process-host/fork-process'
import { isBunAotExecutable, isBunStandaloneRuntime } from '#shared/runtime/bun-compiled-executable'
import { nodeModeEnv } from '#shared/runtime/install-sibling-require'
import { buildOrcaInternalChildArgs } from '#shared/runtime/orcad-internal-child'
import { getSttWorkerPath } from './stt-worker-paths'
import {
  logSttWorkerStderr,
  sttWorkerEnv,
  SttWorkerChildProcess,
  type SttWorkerProcess
} from './stt-worker-process'

function forkedSttWorkerEnv(options: { cpuOnly: boolean }): NodeJS.ProcessEnv {
  return {
    ...nodeModeEnv(sttWorkerEnv(options)),
    // macOS malloc otherwise keeps the recognizer's freed buffers resident. Intel, which decodes on the CPU, is unmeasured.
    ...(process.platform === 'darwin' && process.arch === 'arm64' ? { MallocLargeCache: '0' } : {})
  }
}

/** For orcad, which has no Electron utility processes. */
export function spawnSttForkedProcess(options: { cpuOnly: boolean }): SttWorkerProcess {
  const modulePath = getSttWorkerPath()
  const child = isBunAotExecutable()
    ? spawnProcess({
        program: process.execPath,
        args: buildOrcaInternalChildArgs('run-script', [modulePath]),
        cwd: dirname(process.execPath),
        serialization: 'advanced',
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
        env: forkedSttWorkerEnv(options)
      })
    : forkProcess({
        modulePath,
        cwd: dirname(process.execPath),
        // Structured clone keeps feed audio a Float32Array.
        serialization: 'advanced',
        execArgv: isBunStandaloneRuntime() ? [] : ['--max-semi-space-size=4'],
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
        env: forkedSttWorkerEnv(options)
      })
  const kill = (): void => {
    child.kill('SIGKILL')
  }
  const worker = new SttWorkerChildProcess({
    // The callback swallows sends that race the child's exit; exit reports the failure.
    send: (message) => child.connected && child.send(message, () => undefined),
    kill
  })
  // A child stuck in native code can't hear the IPC disconnect, so orcad's exit takes it down.
  process.once('exit', kill)
  child.once('close', () => process.off('exit', kill))
  logSttWorkerStderr(child.stderr)
  child.on('message', (message) => worker.receiveMessage(message))
  // Exit or close follows every failure that matters and reports it; unheard, 'error' would throw.
  child.on('error', () => undefined)
  // A failed spawn can emit close without exit.
  child.on('exit', (code) => worker.receiveExit(code))
  child.on('close', (code) => worker.receiveExit(code))
  return worker
}
