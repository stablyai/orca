import {
  PublicationPending,
  interactive
} from '../../main/antigravity/profiles/agy-launch-selection'
import { isAbsolute } from 'node:path'
import { resolveAgyProfileLaunch } from '../../main/antigravity/profiles/agy-profile-launch'
import { spawnProcess } from '@orca/process-host'
import { constants } from 'node:os'

export async function execAgyProfile([pin, ...args]: string[]) {
  try {
    const data = process.env.ORCA_AGY_USER_DATA
    if (!data || !isAbsolute(data) || !pin) {
      throw new Error('Missing agy account routing information.')
    }
    const launch = await resolveAgyProfileLaunch(data, pin, args, process.env).catch(
      async (error: unknown) => {
        if (
          !(error instanceof PublicationPending) ||
          pin !== 'current' ||
          process.env.ORCA_AGY_PIN ||
          !interactive(args)
        ) {
          throw error
        }
        console.warn(
          'Your saved Antigravity account is unavailable. Using System default for this run.'
        )
        return resolveAgyProfileLaunch(data, 'default', args, process.env)
      }
    )
    if (process.platform !== 'win32' && process.execve) {
      process.execve(launch.program, [launch.program, ...launch.args], launch.env)
    }
    const child = spawnProcess({ ...launch, cwd: process.cwd(), stdio: 'inherit' })
    const interrupt = () => child.kill('SIGINT')
    const terminate = () => child.kill('SIGTERM')
    process.on('SIGINT', interrupt)
    process.on('SIGTERM', terminate)
    try {
      process.exitCode = await new Promise<number>((resolve, reject) => {
        child.once('error', reject)
        child.once('exit', (code, signal) =>
          resolve(code ?? (signal ? 128 + constants.signals[signal] : 1))
        )
      })
    } finally {
      process.off('SIGINT', interrupt)
      process.off('SIGTERM', terminate)
    }
  } catch (error) {
    process.exitCode = 1
    console.error(error instanceof Error ? error.message : 'Cannot launch agy.')
  }
}
