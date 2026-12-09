import {
  openWithoutRefusedCodexServers,
  withoutCodexMcpConflicts
} from '../../../bots/bot-tools-codex-conflicts'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import { openCodexThread, type CodexOpenedThread } from '../threads/codex-structured-thread-open'
import { prepareCodexThreadSkills } from './codex-structured-skill-roots'

type Connection = Pick<CodexAppServerConnection, 'request'>
type Log = { logger?: StructuredAgentSessionLogger; sessionId: string }
type ThreadLaunch = {
  cwd: string
  threadConfig?: Record<string, unknown>
}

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
 * The launch without the bot servers Codex can't add over its own same-named ones, so the chat
 * still starts; the owner's server keeps the name.
 */
export async function withCodexBotToolsFitted<T extends ThreadLaunch>(
  connection: Connection,
  launch: T,
  log: Log
): Promise<T> {
  if (!launch.threadConfig) {
    return launch
  }
  const { threadConfig, leftOut } = await withoutCodexMcpConflicts(
    connection,
    launch.cwd,
    launch.threadConfig
  )
  warnLeftOut(log, leftOut)
  return leftOut.length === 0 ? launch : { ...launch, threadConfig }
}

export async function withCodexBotToolsAndSkills<
  T extends ThreadLaunch &
    Parameters<typeof prepareCodexThreadSkills>[1] & { linkedSkillsRefused?: () => void }
>(connection: Connection, launch: T, log: Log): Promise<T> {
  const [fitted, skills] = await Promise.all([
    withCodexBotToolsFitted(connection, launch, log),
    prepareCodexThreadSkills(connection, launch, log)
  ])
  if (!skills.rootsTaken) {
    launch.linkedSkillsRefused?.()
  }
  return skills.threadConfig
    ? { ...fitted, threadConfig: { ...fitted.threadConfig, ...skills.threadConfig } }
    : fitted
}

/**
 * Opens the thread, leaving out a bot server Codex still refuses at open: a config it loads only
 * then (a project trusted as the thread starts) slips past the read before it.
 */
export async function openCodexThreadFitted(
  connection: Connection,
  launch: Parameters<typeof openCodexThread>[1],
  options: {
    timeoutMs: number | null | undefined
    signal?: AbortSignal
    shouldWaitForWriter?: (threadId: string) => Promise<boolean>
  },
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
        options.signal,
        options.shouldWaitForWriter
      )
  )
  warnLeftOut(log, leftOut)
  return opened
}
