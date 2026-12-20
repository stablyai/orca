import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { createEngine } from '../engine'
import { prepareCentralCopy } from './central-copy'
import { engineConfigFromEnv, readEnvFile } from './env-file'
import { prepareHostMachine } from './host-machine'
import { rotateLog } from './log-rotation'
import { stateFileFor } from './paths'

const ROTATE_CHECK_MS = 60 * 60 * 1000

function engineVersion(): string {
  const manifest = path.join(__dirname, '..', '..', 'package.json')
  return String(JSON.parse(fs.readFileSync(manifest, 'utf8')).version)
}

export type RunningService = { url: string; machineId: string; stop: () => Promise<void> }

export async function runService(files: {
  envFile: string
  logFile?: string
}): Promise<RunningService> {
  const stateFile = stateFileFor(files.envFile)
  const { config, secretNames } = engineConfigFromEnv(
    readEnvFile(files.envFile),
    path.join(path.dirname(files.envFile), 'orca-runner')
  )
  const dispatcher = z.record(z.string(), z.unknown()).parse(config.options.dispatcher ?? {})
  config.options.dispatcher = dispatcher
  const engine = createEngine(config)
  try {
    await engine.db.migrate()
    const centralMemberId = config.centralDsn
      ? await prepareCentralCopy(engine.db, config, config.centralDsn)
      : null
    const machine = await prepareHostMachine(
      engine,
      { envFile: files.envFile, stateFile },
      engineVersion(),
      centralMemberId
    )
    // The dispatcher reads its options when it starts, so the host can be set here.
    dispatcher.machineId = machine.id
    if (secretNames.length > 0) {
      dispatcher.secretNames = secretNames
    }
    const { url } = await engine.start()
    const { logFile } = files
    const timer = logFile ? setInterval(() => rotateLog(logFile), ROTATE_CHECK_MS) : undefined
    return {
      url,
      machineId: machine.id,
      stop: async () => {
        clearInterval(timer)
        await engine.stop()
      }
    }
  } catch (error) {
    await engine.stop().catch(() => {})
    throw error
  }
}
