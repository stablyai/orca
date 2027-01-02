import type { PtySpawnOptions } from '../../../providers/pty/provider-contract'
import { resolveUnixShell } from '../../../providers/local-pty/local-pty-executable-spawn'
import { resolveSafePtyDefaultCwd } from '../../../providers/working-directory/default-cwd'
import {
  injectHistoryEnv,
  injectWslFishHistoryEnv,
  logHistoryInjection
} from '../../../pty/history/terminal-history'
import { addWslEnvKeys } from '#shared/shell/wsl/wsl-env'

export function isolatesHistory(
  opts: PtySpawnOptions,
  wslDistro: string | undefined
): opts is PtySpawnOptions & { worktreeId: string } {
  return (
    opts.attachOnly !== true &&
    Boolean(opts.worktreeId) &&
    opts.historyIsolationEnabled === true &&
    (process.platform !== 'win32' || Boolean(wslDistro))
  )
}

/** Gives a new shell the history file of its workspace. */
export function withHistoryIsolation(
  opts: PtySpawnOptions,
  wslDistro: string | undefined,
  effectiveCwd: string | undefined
): PtySpawnOptions {
  if (!isolatesHistory(opts, wslDistro)) {
    return opts
  }
  const env = { ...opts.env }
  const shellPath = wslDistro
    ? 'bash'
    : resolveUnixShell(
        opts.shellOverride || env.SHELL || process.env.SHELL || '/bin/zsh',
        effectiveCwd,
        env.PATH
      ).path
  const result = injectHistoryEnv(
    env,
    opts.worktreeId,
    shellPath,
    opts.cwd ?? resolveSafePtyDefaultCwd(),
    wslDistro ? { wslDistro } : undefined
  )
  if (wslDistro) {
    injectWslFishHistoryEnv(env, opts.worktreeId, wslDistro)
    addWslEnvKeys(env, ['HISTFILE', 'fish_history'])
  }
  logHistoryInjection(opts.worktreeId, result)
  return { ...opts, env }
}
