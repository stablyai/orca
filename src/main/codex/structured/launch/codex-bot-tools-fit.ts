import { openWithoutRefusedCodexServers } from '../../../bots/bot-tools-codex-conflicts'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import { openCodexThread, type CodexOpenedThread } from '../threads/codex-structured-thread-open'

type Connection = Pick<CodexAppServerConnection, 'request'>
type Log = { logger?: StructuredAgentSessionLogger; sessionId: string }

function warnLeftOut(log: Log, names: readonly string[]): void {
  if (names.length > 0) {
    log.logger?.warn(
      'codex config has its own server under a bot tool name; the tool is left out',
      {
        scope: 'botTools.codex',
        sessionId: log.sessionId,
        names
      }
    )
  }
}

/**
 * Opens the thread, leaving out a bot server Codex refuses at open because its own config has that
 * name as the other kind; the owner's server keeps the name and a resume keeps its conversation.
 */
export async function openCodexThreadFitted(
  connection: Connection,
  launch: Parameters<typeof openCodexThread>[1],
  options: { timeoutMs: number | null | undefined; signal?: AbortSignal },
  log: Log
): Promise<CodexOpenedThread> {
  const resumeEvidence = launch.resumeEvidence ?? { archived: false }
  const { opened, leftOut } = await openWithoutRefusedCodexServers(
    launch.threadConfig,
    (threadConfig) =>
      openCodexThread(
        connection,
        { ...launch, threadConfig, resumeEvidence },
        options.timeoutMs,
        options.signal
      )
  )
  warnLeftOut(log, leftOut)
  return opened
}
