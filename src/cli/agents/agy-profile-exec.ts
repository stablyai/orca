import { isAbsolute } from 'node:path'
import { resolveAgyProfileLaunch } from '../../main/antigravity/profiles/agy-profile-launch'
import { runAsWrapper } from '../mcp/mcp-exec'

export async function execAgyProfile([pin, ...args]: string[]) {
  try {
    const data = process.env.ORCA_AGY_USER_DATA
    if (!data || !isAbsolute(data) || !pin) {
      throw new Error('Missing agy account routing information.')
    }
    const launch = await resolveAgyProfileLaunch(data, pin, args, process.env)
    if (process.platform !== 'win32' && process.execve) {
      process.execve(launch.program, [launch.program, ...launch.args], launch.env)
    }
    await runAsWrapper(launch.program, launch.args, launch.env, process.cwd())
  } catch (error) {
    process.exitCode = 1
    console.error(error instanceof Error ? error.message : 'Cannot launch agy.')
  }
}
