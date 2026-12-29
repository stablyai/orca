import { homedir } from 'node:os'
import { delimiter } from 'node:path'
import { runProcess } from '@orca/process-host'
import { TUI_AGENT_CONFIG } from '#shared/agent-launch/catalog/tui-agent-config'
import { resolveCommandOnLocalPath } from '../command-path/command-path-resolver'
import { resolveHiddenProbeCwdAsync, withHiddenProbeCwdRecovery } from '../lib/hidden-probe-cwd'
import { perplexityInstallDirectories } from './perplexity-install-directories'

/** Runs the installed Perplexity CLI in the background; null when this machine has none. */
export async function runPerplexityCommand(options: {
  args: readonly string[]
  env: NodeJS.ProcessEnv
  signal: AbortSignal
  timeoutMs: number
  maxOutputBytes: number
}): Promise<Awaited<ReturnType<typeof runProcess>> | null> {
  const { env, signal } = options
  const searchPath = [env.PATH, ...perplexityInstallDirectories(env.HOME ?? homedir())]
    .filter(Boolean)
    .join(delimiter)
  const program = await resolveCommandOnLocalPath(TUI_AGENT_CONFIG.perplexity.detectCmd, {
    platform: process.platform,
    env: process.platform === 'win32' ? env : { ...env, PATH: searchPath }
  })
  if (!program) {
    return null
  }
  return withHiddenProbeCwdRecovery(
    await resolveHiddenProbeCwdAsync(),
    (cwd) => runProcess({ ...options, program, cwd }),
    { signal }
  )
}
