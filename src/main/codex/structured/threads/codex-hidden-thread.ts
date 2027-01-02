import { parseCodexCliVersion } from '#shared/agent-launch/startup/codex-cli-installation'
import { compareAppVersions } from '#shared/app-lifecycle/identity/app-version'
import { isStructuredWorkerHandle } from '#shared/orchestration/workers/structured-worker-handle'
import { isCodexAppServerRequestError } from '../../app-server/codex-app-server-request-error'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import { readCodexThreadId } from '../../app-server/codex-structured-thread-facts'
import { CODEX_HIDDEN_PARENT_SOURCE } from './codex-hidden-parent-source'
import { codexReadOnlyMcpOff } from '../prompts/codex-structured-read-only'

/** The first Codex whose `thread/fork` honors `attachToSource`; older ones ignore it. */
const ATTACHED_THREADS_VERSION = '0.169.0'
const RELEASE_TIMEOUT_MS = 5_000

export function codexThreadIsHidden(launch: {
  hideFromCodexApp?: boolean
  ephemeral?: boolean
  commandEnv?: Record<string, string>
  codexVersion?: string
}): boolean {
  const version = parseCodexCliVersion(launch.codexVersion)
  return (
    !launch.ephemeral &&
    (launch.hideFromCodexApp === true ||
      isStructuredWorkerHandle(launch.commandEnv?.ORCA_TERMINAL_HANDLE)) &&
    (version === null || compareAppVersions(version, ATTACHED_THREADS_VERSION) >= 0)
  )
}

/**
 * Starts a thread the Codex and ChatGPT apps leave out of their chat lists: Codex hides a thread
 * attached to another one, so this one hangs off an empty parent of its own. Null when Codex
 * refuses, having opened no chat.
 */
export async function startHiddenCodexThread(
  connection: Pick<CodexAppServerConnection, 'request' | 'abandon'>,
  thread: {
    /** What the parent must share: a fork takes its loaded parent's defaults for the rest. */
    settings: { cwd: string } & Record<string, unknown>
    config: Record<string, unknown>
    developerInstructions?: string
  },
  timeoutMs: number | null | undefined,
  throwIfAborted: () => void
): Promise<unknown> {
  const request = (method: string, params: Record<string, unknown>): Promise<unknown> => {
    throwIfAborted()
    return connection.request(method, params, { timeoutMs })
  }
  const { settings, config, developerInstructions } = thread
  let parentId: string | null = null
  try {
    const mcpOff = await codexReadOnlyMcpOff(
      connection,
      settings.cwd,
      timeoutMs ?? undefined
    ).catch(() => ({}))
    parentId = readCodexThreadId(
      await request('thread/start', {
        ...settings,
        config: { ...mcpOff, thread_unload_delay_secs: 0 },
        historyMode: 'paginated',
        threadSource: CODEX_HIDDEN_PARENT_SOURCE
      })
    )
    if (!parentId) {
      return null
    }
    // Saves the parent with no context of its own, so the chat still builds all of its own.
    await request('thread/metadata/update', { threadId: parentId, gitInfo: { branch: null } })
    return await request('thread/fork', {
      ...settings,
      ...(Object.keys(config).length > 0 ? { config } : {}),
      ...(developerInstructions ? { developerInstructions } : {}),
      // Codex shows a server's form in Full Access only on a user thread.
      threadSource: 'user',
      threadId: parentId,
      attachToSource: true,
      excludeTurns: true
    })
  } catch (error) {
    if (isCodexAppServerRequestError(error)) {
      return null
    }
    throw error
  } finally {
    if (parentId) {
      releaseParent(connection, parentId)
    }
  }
}

function releaseParent(
  connection: Pick<CodexAppServerConnection, 'request' | 'abandon'>,
  threadId: string
): void {
  if (connection.abandon) {
    connection.abandon(threadId)
    return
  }
  // An idle parent left loaded ends with its app-server.
  void connection
    .request('thread/unsubscribe', { threadId }, { timeoutMs: RELEASE_TIMEOUT_MS })
    .catch(() => undefined)
}
