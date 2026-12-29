import { utilityProcess } from 'electron'
import { getSttWorkerPath } from './stt-worker-paths'
import {
  logSttWorkerStderr,
  STT_UTILITY_PROCESS_NAME,
  sttWorkerEnv,
  SttWorkerChildProcess,
  type SttWorkerProcess
} from './stt-worker-process'

/** A native crash or hang in the recognizer stays out of the app's main process. */
export function spawnSttUtilityProcess(options: { cpuOnly: boolean }): SttWorkerProcess {
  const child = utilityProcess.fork(getSttWorkerPath(), [], {
    serviceName: STT_UTILITY_PROCESS_NAME,
    execArgv: ['--js-flags=--max-semi-space-size=4'],
    stdio: ['ignore', 'ignore', 'pipe'],
    env: sttWorkerEnv(options)
  })
  const worker = new SttWorkerChildProcess({
    send: (message) => child.postMessage(message),
    sendPort: (message, port) => child.postMessage(message, [port]),
    kill: () => {
      // kill() does nothing before the process launches; without this it would load a model nobody can stop.
      if (!child.kill()) {
        child.once('spawn', () => child.kill())
      }
    }
  })
  logSttWorkerStderr(child.stderr)
  child.on('message', (message) => worker.receiveMessage(message))
  // A V8 fatal error is always followed by exit, which reports it; unheard, it would throw in main.
  child.on('error', () => undefined)
  child.on('exit', (code) => worker.receiveExit(code))
  return worker
}
