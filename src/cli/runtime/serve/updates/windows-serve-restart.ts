import { createHash, randomUUID } from 'node:crypto'
import type { ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'
import { spawnProcess } from '@orca/process-host'
import { isSameUserDataPath } from '../../../../shared/remote-runtime/serve-supervisor/serve-user-data-path'

export const WINDOWS_SERVE_RESTART_ENV = 'ORCA_WINDOWS_SERVE_RESTART'
export const WINDOWS_SERVE_RESUME_PID_ENV = 'ORCA_WINDOWS_SERVE_RESUME_PID'

export function isWindowsServeInstall(executable: string, appRoot: string): boolean {
  return (
    process.platform === 'win32' &&
    process.env[WINDOWS_SERVE_RESTART_ENV] === '1' &&
    !process.env.ORCA_APP_EXECUTABLE &&
    process.env.ELECTRON_RUN_AS_NODE === '1' &&
    basename(executable).toLowerCase() === 'orca.exe' &&
    isSameUserDataPath(appRoot, join(dirname(executable), 'resources', 'app.asar.unpacked')) &&
    existsSync(join(dirname(executable), 'Uninstall Orca.exe'))
  )
}

/** NSIS stops every process under the install directory, including both installed CLI processes. */
export async function prepareWindowsServeRestart(executable: string, profile: string) {
  const app = dirname(executable)
  const source = await readFile(join(app, 'resources', 'bin', 'orca.exe'))
  const hash = createHash('sha256').update(source).digest('hex')
  await mkdir(profile, { recursive: true })
  const directory = join(profile, 'serve-supervisor', hash)
  await mkdir(directory, { recursive: true })
  const inside = relative(await realpath(app), await realpath(directory))
  if (!isAbsolute(inside) && inside.split(/[\\/]/)[0] !== '..') {
    throw new Error('The Windows serve restart helper must live outside the install directory.')
  }
  const helper = join(directory, 'orca-serve-restart.exe')
  const matches = async () => (await readFile(helper).catch(() => null))?.equals(source)
  if (!(await matches())) {
    const temp = join(directory, randomUUID())
    try {
      await writeFile(temp, source, { flag: 'wx' })
      await rename(temp, helper).catch(async (error: unknown) => {
        if (!(await matches())) {
          throw error
        }
      })
    } finally {
      await rm(temp, { force: true })
    }
  }
  const child = spawnProcess({
    program: helper,
    args: ['--orca-wait-for-serve-update', app, profile, ...process.argv.slice(2)],
    cwd: profile,
    detached: true, // libuv otherwise puts the waiter in the exiting CLI's kill-on-close job.
    stdio: ['pipe', 'inherit', 'inherit']
  })
  await once(child, 'spawn')
  const pipe = child.stdin!
  pipe.on('error', (error) =>
    process.stderr.write(`[serve] restart helper disconnected: ${error.message}\n`)
  )
  child.unref()
  return {
    supervise(server: ChildProcess) {
      if (server.pid) {
        pipe.write(String(server.pid))
      }
      const disconnect = () => {
        if (server.connected) {
          server.disconnect()
        }
      }
      if (child.exitCode !== null || child.signalCode !== null) {
        disconnect()
      } else {
        child.once('exit', disconnect)
      }
    },
    resume: (pid: number) => pipe.write(String(pid)),
    release: () => pipe.end()
  }
}
