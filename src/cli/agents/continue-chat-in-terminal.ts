import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import type { AgentShowResult } from '#shared/agent-conversations/agent-conversation-contracts'
import { agentForksConversations } from '#shared/agent-launch/startup/agent-resume-argv'
import { chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { SESSION_TABS_CHAT_FORK_CLI_RUNTIME_CAPABILITY } from '#shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import type { RuntimeRpcSuccess } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import type {
  RuntimeMobileSessionCreateTerminalResult,
  RuntimeMobileSessionTabsResult
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { CLIENT_WRITE_REFUSED } from '#shared/rpc-contract/client-writes/client-write-params'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import {
  hasNoEffects,
  isRequestUnsent,
  rewordClientError
} from '../runtime/connection/client-error-recovery'
import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime/connection/types'

const ForkHostStatus = lazyZodSchema(() =>
  z.object({
    runtimeId: z.string().min(1),
    capabilities: z.array(z.string())
  })
)

export async function continueChatInTerminal(
  { client, json }: HandlerContext,
  sessionId: string
): Promise<void> {
  const { result: chat, _meta } = await client.call<AgentShowResult>('agent.show', {
    id: sessionId
  })
  // A /clear lineage keeps its public ID while its open pane follows the running chat.
  const place = chat?.places?.length === 1 ? chat.places[0] : undefined
  const source = place?.kind === 'chat' && place.paneKey && chatPaneKeySessionId(place.paneKey)
  if (chat?.kind !== 'chat' || !place?.worktreeId || !source) {
    throw new RuntimeClientError(
      'chat_fork_source_unavailable',
      'Choose one open chat on this host with `orca agent list`.'
    )
  }
  if (place.agent && !agentForksConversations(place.agent)) {
    throw new RuntimeClientError(
      'chat_fork_source_unavailable',
      `${place.agent} cannot fork a chat into a terminal.`
    )
  }
  if (place.hostId && place.hostId !== LOCAL_EXECUTION_HOST_ID) {
    throw new RuntimeClientError(
      'chat_fork_runtime_incompatible',
      'Use --environment to run this command on the host that owns the chat.'
    )
  }
  const worktree = `id:${place.worktreeId}`
  const params = {
    worktree,
    sourceChatFork: { sessionId: source },
    clientMutationId: randomUUID(),
    select: false,
    activate: false
  }
  let dispatched = false
  const response = await client
    .call<RuntimeMobileSessionCreateTerminalResult>('session.tabs.createTerminal', params, {
      timeoutMs: 120_000,
      preflightRuntimeId: _meta.runtimeId,
      requestSelection: {
        // Older hosts ignore sourceChatFork and can open an empty shell. Check on the create socket.
        separateSocketRefusal:
          'Run this command inside the paired WSL host or pair directly with it.',
        onDispatch() {
          dispatched = true
        },
        paramsForStatus(raw) {
          const status = ForkHostStatus.safeParse(raw)
          if (
            !status.success ||
            !status.data.capabilities.includes(SESSION_TABS_CHAT_FORK_CLI_RUNTIME_CAPABILITY)
          ) {
            throw new RuntimeClientError(
              'incompatible_runtime',
              'Update Orca on the execution host to continue chats in a terminal.'
            )
          }
          if (status.data.runtimeId !== _meta.runtimeId) {
            throw new RuntimeClientError(
              'runtime_unavailable',
              'The host changed after the chat was selected. Run the command again.'
            )
          }
          return params
        }
      }
    })
    .catch((error: unknown) => {
      if (dispatched && !(error instanceof RuntimeRpcFailureError) && !isRequestUnsent(error)) {
        return readForkReceipt(client, params.clientMutationId, _meta.runtimeId)
      }
      throw forkError(error, dispatched ? params.clientMutationId : undefined)
    })
  await printFork(client, json, response, params.clientMutationId, {
    sourceSessionId: chat.orcaSessionId,
    worktreeId: place.worktreeId
  })
}

function forkError(error: unknown, requestId?: string): unknown {
  if (error instanceof RuntimeClientError) {
    if (error.code === 'chat_fork_source_unavailable') {
      return rewordClientError(
        error,
        'This chat has no conversation available to fork. Keep the chat open and wait for a saved reply.',
        error.data
      )
    }
    if (error.code === 'chat_fork_runtime_incompatible') {
      return rewordClientError(
        error,
        'The chat and terminal must run on the same supported host and shell.',
        error.data
      )
    }
    // A rejected write can still have launched a PTY before the handle or layout failed.
    if (
      requestId &&
      !isRequestUnsent(error) &&
      !hasNoEffects(error.data) &&
      [
        'client_disconnected',
        'runtime_timeout',
        'runtime_unavailable',
        'runtime_error',
        'terminal_handle_stale',
        'terminal_create_identity_conflict'
      ].includes(error.code)
    ) {
      return new RuntimeClientError(
        'chat_fork_outcome_unknown',
        `The host may have opened the terminal. Check \`orca terminal list\` on the same host before creating another copy. Request ID ${requestId}.`,
        { requestId, cause: error.code }
      )
    }
  }
  return error
}

export async function recoverChatTerminal(
  { client, json }: HandlerContext,
  requestId: string
): Promise<void> {
  if (!z.uuid().safeParse(requestId).success) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Use the request ID from the lost reply with --recover.'
    )
  }
  await printFork(client, json, await readForkReceipt(client, requestId), requestId)
}

async function readForkReceipt(
  client: HandlerContext['client'],
  requestId: string,
  preflightRuntimeId?: string
): Promise<RuntimeRpcSuccess<RuntimeMobileSessionCreateTerminalResult>> {
  try {
    const answer = await client.call<RuntimeMobileSessionCreateTerminalResult>(
      'clientWrite.answer',
      { method: 'session.tabs.createTerminal', clientWriteId: requestId },
      { timeoutMs: 5000, preflightRuntimeId }
    )
    if (!preflightRuntimeId || answer._meta.runtimeId === preflightRuntimeId) {
      return answer
    }
  } catch (error) {
    const data = error instanceof RuntimeClientError ? error.data : null
    if (
      data &&
      typeof data === 'object' &&
      CLIENT_WRITE_REFUSED in data &&
      data[CLIENT_WRITE_REFUSED] === true
    ) {
      throw forkError(error, requestId)
    }
  }
  throw new RuntimeClientError(
    'chat_fork_outcome_unknown',
    `The host may have opened the terminal. Run \`orca chat continue-in-terminal --recover ${requestId}\` on the same host before opening another copy.`,
    { requestId }
  )
}

async function printFork(
  client: HandlerContext['client'],
  json: boolean,
  response: RuntimeRpcSuccess<RuntimeMobileSessionCreateTerminalResult>,
  requestId: string,
  source?: { sourceSessionId: string; worktreeId: string }
): Promise<void> {
  const tab = response.result?.tab
  if (
    tab?.type !== 'terminal' ||
    !tab.parentTabId ||
    (tab.status === 'pending-handle'
      ? tab.terminal !== null
      : typeof tab.terminal !== 'string' || !tab.terminal.trim())
  ) {
    throw new RuntimeClientError(
      'invalid_runtime_response',
      'The host returned no usable terminal. Check `orca terminal list` on the same host before retrying.',
      { requestId }
    )
  }
  const { warning, startupCwdFallback, forkedProviderSessionId } = response.result
  const result = {
    ...(source ?? { requestId }),
    handle: source
      ? await readTerminalHandle(client, tab, `id:${source.worktreeId}`, response._meta.runtimeId)
      : tab.terminal,
    tabId: tab.parentTabId,
    // A later session in the same shell can have the same agent, pane and PTY incarnation.
    providerSessionId:
      typeof forkedProviderSessionId === 'string' && forkedProviderSessionId.trim()
        ? forkedProviderSessionId
        : null,
    ...(warning && { warning }),
    ...(startupCwdFallback && { startupCwdFallback })
  }
  printResult({ ...response, result }, json, ({ handle, tabId, providerSessionId }) =>
    [
      !source
        ? `Original tab ${tabId}.${handle ? ` Terminal ${handle}.` : ''}`
        : handle
          ? `Opened terminal ${handle}.`
          : `Created tab ${tabId}. Its terminal handle is pending.`,
      providerSessionId
        ? `Provider session ${providerSessionId}`
        : 'The host did not provide a confirmed copy ID.',
      ...(warning ? ['The desktop could not show the new tab.'] : []),
      ...(startupCwdFallback
        ? ['The saved folder was unavailable. The terminal opened at the workspace root.']
        : [])
    ].join('\n')
  )
}

// A published tab can precede its handle. Never repeat the create to retrieve it.
async function readTerminalHandle(
  client: HandlerContext['client'],
  tab: RuntimeMobileSessionCreateTerminalResult['tab'],
  worktree: string,
  preflightRuntimeId: string
): Promise<string | null> {
  if (tab.terminal || !tab.incarnationId) {
    return tab.terminal
  }
  for (const ms of [750, 1750]) {
    await delay(ms)
    const snapshot = await client
      .call<RuntimeMobileSessionTabsResult>(
        'session.tabs.list',
        { worktree },
        { preflightRuntimeId, timeoutMs: 2000 }
      )
      .catch(() => null)
    if (
      snapshot?._meta?.runtimeId !== preflightRuntimeId ||
      !Array.isArray(snapshot.result?.tabs)
    ) {
      break
    }
    const current = snapshot.result.tabs.find((entry) => entry?.id === tab.id)
    if (
      current?.type !== 'terminal' ||
      current.incarnationId !== tab.incarnationId ||
      (tab.ptyId && current.ptyId !== tab.ptyId)
    ) {
      break
    }
    if (
      current.status === 'ready' &&
      typeof current.terminal === 'string' &&
      current.terminal.trim()
    ) {
      return current.terminal
    }
  }
  return null
}
