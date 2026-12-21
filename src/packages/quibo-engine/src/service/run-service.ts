import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { EngineError } from '../contracts/errors'
import { nameFailedDatabase } from '../db/name-failed-database'
import { createEngine } from '../engine'
import { prepareCentralCopy } from './central-copy'
import {
  ENV_KEYS,
  engineConfigFromEnv,
  passthroughEnv,
  readEnvFile,
  writeEnvFile
} from './env-file'
import { followRunAgentsOff, prepareHostMachine } from './host-machine'
import { rotateLog } from './log-rotation'
import { stateFileFor } from './paths'
import { redeemInvite } from './redeem-invite'
import { resolveVaultKey } from './vault-key'

const ROTATE_CHECK_MS = 60 * 60 * 1000

function engineVersion(): string {
  const manifest = path.join(__dirname, '..', '..', 'package.json')
  return String(JSON.parse(fs.readFileSync(manifest, 'utf8')).version)
}

export type RunningService = { url: string; machineId: string; stop: () => Promise<void> }

const EXPLAIN_MS = 60_000

export async function runService(files: {
  envFile: string
  logFile?: string
}): Promise<RunningService> {
  const stateFile = stateFileFor(files.envFile)
  const serviceEnv = readEnvFile(files.envFile)
  const { config, secretNames } = engineConfigFromEnv(
    serviceEnv,
    path.join(path.dirname(files.envFile), 'orca-runner')
  )
  // Runners spawn the orca and herdr CLIs with process.env.
  Object.assign(process.env, passthroughEnv(serviceEnv))
  const dispatcher = z.record(z.string(), z.unknown()).parse(config.options.dispatcher ?? {})
  dispatcher.unsentDir ??= path.join(path.dirname(files.envFile), 'unsent')
  config.options.dispatcher = dispatcher
  config.options.vaultKey = resolveVaultKey(config.options, serviceEnv, files.envFile)
  if (config.centralDsn) {
    config.centralDsn = await redeemInvite(config.centralDsn, (dsn) => {
      writeEnvFile(files.envFile, { ...readEnvFile(files.envFile), [ENV_KEYS.centralDsn]: dsn })
    })
  }
  const engine = createEngine(config)
  let unfollow: (() => void) | undefined
  try {
    await engine.db.migrate().catch((error: unknown) => {
      throw nameFailedDatabase(error, 'local')
    })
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
    unfollow = await followRunAgentsOff(engine, files.envFile, machine.id, centralMemberId)
    const { url } = await engine.start()
    const { logFile } = files
    const timer = logFile ? setInterval(() => rotateLog(logFile), ROTATE_CHECK_MS) : undefined
    return {
      url,
      machineId: machine.id,
      stop: async () => {
        clearInterval(timer)
        unfollow?.()
        await engine.stop()
      }
    }
  } catch (error) {
    unfollow?.()
    // The app can only show why nothing works if something answers it.
    if (error instanceof EngineError && error.code === 'update-required') {
      const answering = await engine.api.listen(error).catch(() => null)
      if (answering) {
        // Then fail as before, so the supervisor restarts and tries the update again.
        await delay(EXPLAIN_MS)
      }
    }
    await engine.stop().catch(() => {})
    throw error
  }
}
