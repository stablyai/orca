import { homedir } from 'node:os'
import { runProcess } from '@orca/process-host'
import { z } from 'zod'
import { structuredAgentRuntimeMetadata } from '../runtime/agent-session/installation/structured-agent-runtime-metadata'
import {
  resolveHostStructuredAgentLaunchEnvironment,
  type LaunchEnvironmentSettings
} from '../runtime/agent-session/launch/structured-agent-launch-support'

export function parseSakanaHealth(stdout: string) {
  try {
    return z
      .object({
        version: z.string().regex(/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/),
        acp: z.boolean(),
        credentialsConfigured: z.boolean()
      })
      .safeParse(JSON.parse(stdout)).data
  } catch {
    return undefined
  }
}

// Read the selected CLI's local login state. Never inspect credential files or echo probe output.
export async function sakanaHealth(settings: LaunchEnvironmentSettings) {
  const check = structuredAgentRuntimeMetadata('sakana')?.launchCheck
  if (!check) {
    return undefined
  }
  const launch = await check.resolveLaunch(
    await resolveHostStructuredAgentLaunchEnvironment('sakana', settings),
    settings
  )
  const result = await runProcess({
    program: launch.command,
    args: [...launch.prefixArgs, 'doctor', '--json'],
    env: launch.env,
    cwd: homedir(),
    timeoutMs: 5000,
    maxOutputBytes: 4096,
    killOnOutputLimit: true,
    terminationBarrier: true
  })
  return result.code === 0 && !result.outputTruncated && !result.timedOut
    ? parseSakanaHealth(result.stdout)
    : undefined
}
