import { isSystemSessionEnding } from '../../crash-reporting/process-exits/expected-teardown-state'
import { providerRelayQuitting } from '../../provider-relay/app-provider-relays'
import { isHostQuitPending } from '../../startup/quit/host-shutdown-state'
import type { CodexAppServerExit } from './codex-app-server-connection-types'
import type {
  CodexSharedServerProblemFacts,
  CodexSharedServerProblemStage
} from './codex-server-launch-telemetry'

type ExitCause = CodexSharedServerProblemFacts['props']['exit_cause']

export function codexServerExitCause(
  stage: CodexSharedServerProblemStage,
  exit: CodexAppServerExit | undefined
): ExitCause {
  if (stage !== 'running' || !exit) {
    return undefined
  }
  if (isHostQuitPending() || isSystemSessionEnding()) {
    return 'host_quitting'
  }
  if (exit.endedBy !== undefined || exit.relayStop !== undefined) {
    return undefined
  }
  if (exit.inputAtExit === 'watcher-lost') {
    return 'watcher_lost'
  }
  if (exit.code !== 0 || Boolean(exit.signal)) {
    return undefined
  }
  if (exit.inputFailed) {
    return 'input_failed'
  }
  if (exit.inputAtExit === 'open') {
    return 'input_open'
  }
  return exit.inputAtExit === 'closed' ? 'input_closed' : 'unknown'
}

/** Whether a server exit after initialize is an unexpected stop for shared and separate servers. */
export function isUnexpectedCodexServerExit(
  exit: CodexAppServerExit | undefined,
  handedOff: boolean
): boolean {
  const expectedDaemonStop =
    !exit?.endedBy && (exit?.relayStop === 'idle-stopped' || exit?.relayStop === 'cap-stopped')
  return (
    (exit?.expected !== true || exit.endedBy !== undefined) &&
    !expectedDaemonStop &&
    !providerRelayQuitting() &&
    !handedOff
  )
}
