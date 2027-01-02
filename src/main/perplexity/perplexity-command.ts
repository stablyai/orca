import { homedir } from 'node:os'
import { delimiter } from 'node:path'
import { runProcess } from '@orca/process-host'
import { withoutAgentSubcommand } from '#shared/agent-launch/startup/agent-command-subcommand'
import { TUI_AGENT_CONFIG } from '#shared/agent-launch/catalog/tui-agent-config'
import { hasExplicitTuiLaunchCommand } from '#shared/agent-launch/startup/tui-agent-launch-command-override'
import { resolveCommandOnLocalPath } from '../command-path/command-path-resolver'
import { resolveHiddenProbeCwdAsync, withHiddenProbeCwdRecovery } from '../lib/hidden-probe-cwd'
import { readWindowsDiscoveryPath } from '../pty/environment/windows-discovery-path'
import {
  resolveStructuredAgentCommandAsync,
  type StructuredAgentCommandSettings
} from '../native-chat/agent-launch/structured-agent-command-resolution'
import { perplexityInstallDirectories } from './perplexity-install-directories'

// Windows can shorten the PATH a process gets; the lookup uses the full one recorded for it.
const searchPathFor = (env: NodeJS.ProcessEnv): string =>
  [
    readWindowsDiscoveryPath(env) ?? env.PATH ?? env.Path,
    ...perplexityInstallDirectories(env.HOME ?? env.USERPROFILE ?? homedir())
  ]
    .filter(Boolean)
    .join(delimiter)

/** A Command setting's arguments without the terminal session's `computer`, which Orca's own
 *  subcommands replace. */
export const perplexityCommandSettingArgs = (
  prefixArgs: readonly string[],
  program: string
): string[] => withoutAgentSubcommand([program, ...prefixArgs], 'perplexity', 'computer').slice(1)

/** The program a Command setting names, as chats launch it; undefined without one, so the usual
 *  lookup applies. Throws when that program can't run. */
export async function configuredPerplexityCommand(
  settings: StructuredAgentCommandSettings | undefined,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal
): Promise<{ command: string; prefixArgs: string[] } | undefined> {
  if (!settings || !hasExplicitTuiLaunchCommand(settings, 'perplexity')) {
    return undefined
  }
  const { command, prefixArgs } = await resolveStructuredAgentCommandAsync('perplexity', settings, {
    pathEnv: searchPathFor(env),
    homePath: env.HOME ?? env.USERPROFILE ?? homedir(),
    signal
  })
  return { command, prefixArgs: perplexityCommandSettingArgs(prefixArgs, command) }
}

/** Runs the installed Perplexity CLI in the background; null when this machine has none. */
export async function runPerplexityCommand(options: {
  args: readonly string[]
  /** The program from the Command setting, which the usual lookup may not find. */
  configured?: { command: string; prefixArgs: readonly string[] }
  env: NodeJS.ProcessEnv
  signal: AbortSignal
  timeoutMs: number
  maxOutputBytes: number
}): Promise<Awaited<ReturnType<typeof runProcess>> | null> {
  const { env, signal, configured } = options
  const program =
    configured?.command ??
    (await resolveCommandOnLocalPath(TUI_AGENT_CONFIG.perplexity.detectCmd, {
      platform: process.platform,
      env: process.platform === 'win32' ? env : { ...env, PATH: searchPathFor(env) }
    }))
  if (!program) {
    return null
  }
  return withHiddenProbeCwdRecovery(
    await resolveHiddenProbeCwdAsync(),
    (cwd) =>
      runProcess({
        ...options,
        args: [...(configured?.prefixArgs ?? []), ...options.args],
        program,
        cwd
      }),
    { signal }
  )
}
