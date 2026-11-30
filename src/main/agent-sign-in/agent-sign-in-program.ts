import { access, constants } from 'node:fs/promises'
import {
  buildWindowsCmdShimCommandLine,
  isCmdInterpretedProgram,
  quoteWindowsArgumentLikeLibuv
} from '@orca/process-host/windows-command-line'
import { resolveWindowsCmdShimAsync } from '@orca/process-host/windows-cmd-shim-resolution'
import { AGENT_SIGN_IN_ERRORS } from '../../shared/agent-session/lifecycle/launch/agent-sign-in-contract'
import type { PtyProgramLaunch } from '../../shared/terminal/pty/launch/pty-program-launch'
import { resolveProviderExecPath } from '../provider-process/provider-exec-path'
import type { SignInPreparation } from './sign-in-preparation'

function unsupported(): Error {
  return new Error(AGENT_SIGN_IN_ERRORS.unsupported)
}

/** The PTY program: exact exec on POSIX (no PATH search, no ENOEXEC shell), Windows spawn rules. */
export async function exactProgram(
  command: string,
  args: string[],
  env: Record<string, string>,
  operation: SignInPreparation
): Promise<{ program: PtyProgramLaunch; launchedPaths: string[]; env: Record<string, string> }> {
  if (process.platform !== 'win32') {
    const helper = resolveProviderExecPath()
    // The packaged helper execve()s the file itself; without it sign-in can't promise that.
    if (
      !(await access(helper, constants.X_OK).then(
        () => true,
        () => false
      ))
    ) {
      throw unsupported()
    }
    operation.signal.throwIfAborted()
    return {
      program: { file: helper, args: ['--exec-exact', '--', command, ...args] },
      launchedPaths: [command],
      env
    }
  }
  const lower = command.toLowerCase()
  if (lower.endsWith('.ps1')) {
    throw unsupported()
  }
  if (isCmdInterpretedProgram(command)) {
    const shim = await resolveWindowsCmdShimAsync(command, env, operation.signal)
    if (shim) {
      const argv = [...shim.prefixArgs, ...args]
      return {
        program: { file: shim.program, args: argv.map(quoteWindowsArgumentLikeLibuv).join(' ') },
        launchedPaths: [shim.program, ...shim.prefixArgs.slice(0, 1)],
        env: shim.env ? { ...env, ...definedEnv(shim.env) } : env
      }
    }
    const comSpec = env.ComSpec ?? process.env.ComSpec ?? 'cmd.exe'
    return {
      program: { file: comSpec, args: buildWindowsCmdShimCommandLine(command, args) },
      launchedPaths: [comSpec, command],
      env
    }
  }
  return {
    program: { file: command, args: args.map(quoteWindowsArgumentLikeLibuv).join(' ') },
    launchedPaths: [command],
    env
  }
}

function definedEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const defined: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) {
      defined[key] = value
    }
  }
  return defined
}

