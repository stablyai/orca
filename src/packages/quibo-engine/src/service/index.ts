import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { EngineError, type ServiceManager } from '../contracts'
import { ENV_KEYS, engineConfigFromEnv, readEnvFile, writeEnvFile } from './env-file'
import { launchAgentPlist, runLaunchctl, type Launchctl } from './launchd'
import { rotateLog } from './log-rotation'
import { SERVICE_LABEL, servicePaths, stateFileFor } from './paths'
import { readServiceState, writeServiceState } from './service-state'

export type ServiceManagerOptions = {
  /** Written to the env file on install; without it the file must already exist. */
  dsn?: string
  /** Same rule as `dsn`; an empty string turns central claims off. */
  centralDsn?: string
  /** Other env file keys to set on install. */
  settings?: Record<string, string>
  home?: string
  /** A second install needs its own label, and its own env file. */
  label?: string
  envFile?: string
  logFile?: string
  launchctl?: Launchctl
  entryPoint?: string
}

const UNLOAD_TIMEOUT_MS = 30_000

/** Version managers put per-shell symlinks on PATH that are gone by the next login. */
function durableSearchPath(searchPath: string): string {
  const entries = searchPath.split(path.delimiter).map((entry) => {
    try {
      return fs.realpathSync(entry)
    } catch {
      return entry
    }
  })
  return [...new Set(entries)].join(path.delimiter)
}

export function createServiceManager(options: ServiceManagerOptions = {}): ServiceManager {
  const label = options.label ?? SERVICE_LABEL
  // The label names the plist file, so it must not be able to leave the agents folder.
  if (!/^[\w.-]+$/.test(label)) {
    throw new EngineError('invalid', `Invalid service label: ${label}`)
  }
  const paths = servicePaths(options.home, label)
  // launchd starts jobs in /, so relative paths would break.
  if (options.envFile) {
    paths.envFile = path.resolve(options.envFile)
  }
  if (options.logFile) {
    paths.logFile = path.resolve(options.logFile)
  }
  const launchctl = options.launchctl ?? runLaunchctl
  const entryPoint = options.entryPoint ?? path.join(__dirname, 'main.js')

  const domain = (): string => {
    const uid = process.getuid?.()
    if (process.platform !== 'darwin' || uid === undefined) {
      throw new EngineError('invalid', 'The engine service needs launchd, which is macOS only')
    }
    return `gui/${uid}`
  }

  const unload = async (target: string): Promise<void> => {
    const service = `${target}/${label}`
    // Fails when nothing is loaded, so the result is checked with print instead.
    const bootout = await launchctl(['bootout', service])
    // bootout can return while the job is still stopping, and bootstrap fails until it is gone.
    const deadline = Date.now() + UNLOAD_TIMEOUT_MS
    while ((await launchctl(['print', service])).code === 0) {
      if (Date.now() > deadline) {
        throw new EngineError('invalid', `launchctl bootout failed: ${bootout.output}`)
      }
      await delay(200)
    }
  }

  return {
    async install() {
      const target = domain()
      if (!fs.existsSync(entryPoint)) {
        throw new EngineError('invalid', `Build the engine first: ${entryPoint} is missing`)
      }
      const env = fs.existsSync(paths.envFile) ? readEnvFile(paths.envFile) : {}
      if (options.dsn) {
        env[ENV_KEYS.dsn] = options.dsn
      }
      if (options.centralDsn !== undefined) {
        env[ENV_KEYS.centralDsn] = options.centralDsn
      }
      Object.assign(env, options.settings)
      engineConfigFromEnv(env, path.dirname(paths.envFile))
      writeEnvFile(paths.envFile, env)

      await unload(target)
      // Forgetting the version makes the next start turn run agents off.
      const stateFile = stateFileFor(paths.envFile)
      writeServiceState(stateFile, { machineId: readServiceState(stateFile).machineId })

      fs.mkdirSync(path.dirname(paths.logFile), { recursive: true, mode: 0o700 })
      rotateLog(paths.logFile)
      fs.mkdirSync(paths.agentsDir, { recursive: true })
      fs.writeFileSync(
        paths.plistFile,
        launchAgentPlist({
          label,
          programArguments: [
            process.execPath,
            entryPoint,
            'run',
            '--env-file',
            paths.envFile,
            '--log-file',
            paths.logFile
          ],
          logFile: paths.logFile,
          searchPath: durableSearchPath(process.env.PATH ?? '/usr/bin:/bin')
        }),
        { mode: 0o644 }
      )
      const loaded = await launchctl(['bootstrap', target, paths.plistFile])
      if (loaded.code !== 0) {
        throw new EngineError('invalid', `launchctl bootstrap failed: ${loaded.output}`)
      }
    },

    /** Keeps the env file, logs and database. */
    async uninstall() {
      await unload(domain())
      fs.rmSync(paths.plistFile, { force: true })
    },

    async status() {
      const target = domain()
      const installed = fs.existsSync(paths.plistFile)
      const printed = await launchctl(['print', `${target}/${label}`])
      const running = printed.code === 0 && /^\s*state = running$/m.test(printed.output)
      let detail = running ? `Running, logs in ${paths.logFile}` : 'Not installed'
      if (!running && installed) {
        detail = `Installed but not running, see ${paths.logFile}`
      }
      return { installed, running, detail }
    }
  }
}
