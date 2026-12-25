import {
  openWithoutRefusedCodexServers,
  withoutCodexMcpConflicts
} from '../../../bots/tools/bot-tools-codex-conflicts'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import { openCodexThread, type CodexOpenedThread } from '../threads/codex-structured-thread-open'
import { prepareCodexThreadSkills } from './codex-structured-skill-roots'

type Connection = Pick<CodexAppServerConnection, 'request' | 'markOutdated'>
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
 * The launch with its skill setup, without the bot servers that setup's own `config/read` shows Codex
 * can't add over its same-named ones (the owner's server keeps the name). It asks Codex nothing for
 * this: with no such read, the open finds a clash instead (`openCodexThreadFitted`).
 */
export async function withCodexBotToolsAndSkills<
  T extends {
    cwd: string
    threadConfig?: Record<string, unknown>
    linkedSkillsRefused?: () => void
  } & Parameters<typeof prepareCodexThreadSkills>[1]
>(
  connection: Connection,
  launch: T,
  log: Log
): Promise<{ launch: T; configRead?: unknown; configReadFailed?: true }> {
  const skills = await prepareCodexThreadSkills(connection, launch, log)
  if (!skills.rootsTaken) {
    launch.linkedSkillsRefused?.()
  }
  let threadConfig = launch.threadConfig
  if (threadConfig && 'configRead' in skills) {
    const fitted = withoutCodexMcpConflicts(skills.configRead, threadConfig)
    warnLeftOut(log, fitted.leftOut)
    threadConfig = fitted.threadConfig
  }
  const next =
    threadConfig === launch.threadConfig && !skills.threadConfig
      ? launch
      : { ...launch, threadConfig: { ...threadConfig, ...skills.threadConfig } }
  return {
    launch: next,
    ...('configRead' in skills ? { configRead: skills.configRead } : {}),
    ...(skills.configReadFailed ? { configReadFailed: true as const } : {})
  }
}

/** Bounds the one `config/read` after a refused open, as the skill setup's read is bounded. */
const REFUSED_OPEN_READ_BUDGET_MS = 2_000

/**
 * Opens the thread, leaving out a bot server Codex refuses at open because its own config has that
 * name as the other kind; the owner's server keeps the name and a resume keeps its conversation.
 * After a refusal one `config/read` finds the other such servers, so they are all left out at once.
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
      ),
    {
      readConfig: () =>
        connection.request(
          'config/read',
          { cwd: launch.cwd },
          { timeoutMs: REFUSED_OPEN_READ_BUDGET_MS }
        )
    }
  )
  warnLeftOut(log, leftOut)
  return opened
}
