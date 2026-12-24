import type { RuntimeMobileSessionCreateTerminalResult as CreatedTerminal } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'

export type StartedPty = Pick<
  CreatedTerminal,
  'startupCwdFallback' | 'codexRestartKeptOldAccount'
> & { id: string }

export function startedPtyResult(
  id: string,
  started: Pick<CreatedTerminal, 'startupCwdFallback' | 'codexRestartKeptOldAccount'>
): StartedPty {
  return {
    id,
    startupCwdFallback: started.startupCwdFallback,
    ...(started.codexRestartKeptOldAccount ? { codexRestartKeptOldAccount: true as const } : {})
  }
}
