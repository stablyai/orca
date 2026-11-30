import { homedir } from 'node:os'
import type { PtyProgramLaunch } from '../../../shared/terminal/pty/launch/pty-program-launch'
import type { PtySpawnOptions } from '../pty/provider-contract'
import type { LocalPtyLaunchPlan } from './local-pty-launch-plan'

/** A program pane's plan: the program in the caller's cwd, with no shell, readiness or fallback. */
export function programLocalPtyLaunchPlan(
  args: PtySpawnOptions,
  program: PtyProgramLaunch
): LocalPtyLaunchPlan {
  const cwd = args.cwd ?? homedir()
  return {
    startupAgentRecognition: null,
    defaultCwd: cwd,
    cwd,
    wslInfo: null,
    worktreeWslContext: undefined,
    preferredWslContext: undefined,
    launchWslContext: undefined,
    shellPath: program.file,
    shellArgs: typeof program.args === 'string' ? [] : program.args,
    effectiveCwd: cwd,
    validationCwd: cwd,
    startupCommandDeliveredInShellArgs: false,
    windowsFallbackAttempts: [],
    shellReadyLaunch: null,
    getFallbackShellReadyConfig: undefined,
    primaryPreLaunchEnv: {},
    isWslShell: false,
    launchWslDistro: null
  }
}
