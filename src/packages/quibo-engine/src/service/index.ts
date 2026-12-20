import fs from 'node:fs'
import path from 'node:path'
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
  home?: string
  launchctl?: Launchctl
  entryPoint?: string
}

export function createServiceManager(options: ServiceManagerOptions = {}): ServiceManager {
  const paths = servicePaths(options.home)
  const launchctl = options.launchctl ?? runLaunchctl
  const entryPoint = options.entryPoint ?? path.join(__dirname, 'main.js')

  const domain = (): string => {
    const uid = process.getuid?.()
    if (process.platform !== 'darwin' || uid === undefined) {
      throw new EngineError('invalid', 'The engine service needs launchd, which is macOS only')
    }
    return `gui/${uid}`
  }

  /** Fails when nothing is loaded, which is what both callers want to ignore. */
  const unload = async (target: string): Promise<void> => {
    await launchctl(['bootout', `${target}/${SERVICE_LABEL}`])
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
          label: SERVICE_LABEL,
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
          searchPath: process.env.PATH ?? '/usr/bin:/bin'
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
      const printed = await launchctl(['print', `${target}/${SERVICE_LABEL}`])
      const running = printed.code === 0 && /^\s*state = running$/m.test(printed.output)
      let detail = running ? `Running, logs in ${paths.logFile}` : 'Not installed'
      if (!running && installed) {
        detail = `Installed but not running, see ${paths.logFile}`
      }
      return { installed, running, detail }
    }
  }
}
