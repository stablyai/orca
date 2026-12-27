import type { spawnCodexAppServerConnection } from './codex-app-server-connection'
import type { CodexAppServerConnection } from './codex-app-server-connection-types'
import { isUnexpectedCodexServerExit } from './codex-server-exit-cause'
import {
  reportCodexServerLaunch,
  reportCodexServerStarted,
  reportCodexSharedServerProblem,
  type CodexServerFallbackReason,
  type CodexServerMode
} from './codex-server-launch-telemetry'
import { codexSharedServerProblemFacts } from './shared-servers/codex-shared-server-problem-facts'

export function trackSeparateCodexServer(
  open: typeof spawnCodexAppServerConnection,
  codexVersion: string | undefined,
  mode: CodexServerMode,
  fallbackReason?: CodexServerFallbackReason
): typeof spawnCodexAppServerConnection {
  return async (launch, handlers, spawnImpl) => {
    let connection: CodexAppServerConnection | undefined
    let initialized = false
    let counted = false
    let reattached = false
    const startedAt = Date.now()
    connection = await open(
      launch,
      {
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
            (counted || reattached) &&
            isUnexpectedCodexServerExit(exit, connection?.relay?.handedOff?.() === true)
          ) {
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
              counted
            )
          }
          handlers?.onExit?.(error, exit)
        }
      },
      spawnImpl
    )
    reportCodexServerLaunch(mode, fallbackReason)
    return connection
  }
}
