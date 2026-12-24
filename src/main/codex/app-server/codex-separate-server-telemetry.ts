import { isSystemSessionEnding } from '../../crash-reporting/process-exits/expected-teardown-state'
import { providerRelayQuitting } from '../../provider-relay/app-provider-relays'
import { isHostQuitPending } from '../../startup/quit/host-shutdown-state'
import type { CodexAppServerLaunch } from './codex-app-server-connection'
import type {
  CodexAppServerConnection,
  CodexAppServerConnectionHandlers,
  CodexAppServerExit
} from './codex-app-server-connection-types'
import {
  reportCodexServerLaunch,
  reportCodexServerStarted,
  reportCodexSharedServerProblem,
  type CodexServerFallbackReason,
  type CodexServerMode,
  type CodexSharedServerProblemFacts,
  type CodexSharedServerProblemStage
} from './codex-server-launch-telemetry'
import { codexSharedServerProblemFacts } from './shared-servers/codex-shared-server-problem-facts'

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

export function createTrackedSeparateCodexServerOpener(
  codexVersion: string | undefined,
  wantsShared: boolean
) {
  const openTracked = async (
    open: (
      launch: CodexAppServerLaunch,
      handlers?: CodexAppServerConnectionHandlers
    ) => Promise<CodexAppServerConnection>,
    launch: CodexAppServerLaunch,
    handlers: CodexAppServerConnectionHandlers | undefined,
    mode: CodexServerMode,
    fallbackReason?: CodexServerFallbackReason
  ): Promise<CodexAppServerConnection> => {
    let connection: CodexAppServerConnection | undefined
    let initialized = false
    let counted = false
    let reattached = false
    let stopReported = false
    const startedAt = Date.now()
    connection = await open(launch, {
      ...handlers,
      onInitialized: () => {
        if (!initialized) {
          initialized = true
          reattached = connection?.relay?.reattached === true
          if (!reattached) {
            counted = reportCodexServerStarted(mode, Boolean(connection?.relay))
          }
        }
        handlers?.onInitialized?.()
      },
      onExit: (error, exit) => {
        if (
          initialized &&
          !stopReported &&
          (counted || reattached) &&
          isUnexpectedCodexServerExit(exit, connection?.relay?.handedOff?.() === true)
        ) {
          stopReported = true
          reportCodexSharedServerProblem(
            exit?.endedBy ? 'protocol_failure' : 'crashed',
            codexSharedServerProblemFacts(null, 'running', {
              error,
              exit,
              launch,
              codexVersion,
              mode,
              relayed: Boolean(connection?.relay),
              startedAt,
              reattached
            }),
            { counted }
          )
        }
        handlers?.onExit?.(error, exit)
      }
    })
    reportCodexServerLaunch(mode, fallbackReason)
    return connection
  }

  return {
    own: (
      open: (
        launch: CodexAppServerLaunch,
        handlers?: CodexAppServerConnectionHandlers
      ) => Promise<CodexAppServerConnection>,
      launch: CodexAppServerLaunch,
      handlers: CodexAppServerConnectionHandlers | undefined,
      fallbackReason?: CodexServerFallbackReason
    ) =>
      openTracked(
        open,
        launch,
        handlers,
        wantsShared ? 'fallback' : 'dedicated',
        wantsShared ? fallbackReason : undefined
      ),
    uncontained: (
      open: (
        launch: CodexAppServerLaunch,
        handlers?: CodexAppServerConnectionHandlers
      ) => Promise<CodexAppServerConnection>,
      launch: CodexAppServerLaunch,
      handlers: CodexAppServerConnectionHandlers | undefined
    ) => openTracked(open, launch, handlers, 'fallback', 'uncontained')
  }
}
