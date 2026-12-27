import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import type { AgentShowResult } from '#shared/agent-conversations/agent-conversation-contracts'
import { agentForksConversations } from '#shared/agent-launch/startup/agent-resume-argv'
import { chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { SESSION_TABS_CHAT_FORK_CLI_RUNTIME_CAPABILITY } from '#shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import type {
  RuntimeMobileSessionCreateTerminalResult,
  RuntimeMobileSessionTabsResult
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'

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
  const response = await client
    .call<RuntimeMobileSessionCreateTerminalResult>('session.tabs.createTerminal', params, {
      timeoutMs: 120_000,
      preflightRuntimeId: _meta.runtimeId,
      requestSelection: {
        // Older hosts ignore sourceChatFork and can open an empty shell. Check on the create socket.
        separateSocketRefusal:
          'Run this command inside the paired WSL host or pair directly with it.',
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
      if (error instanceof RuntimeClientError) {
        if (error.code === 'chat_fork_source_unavailable') {
          throw new RuntimeClientError(
            error.code,
            'This chat has no conversation available to fork. Keep the chat open and wait for a saved reply.'
          )
        }
        if (error.code === 'chat_fork_runtime_incompatible') {
          throw new RuntimeClientError(
            error.code,
            'The chat and terminal must run on the same supported host and shell.'
          )
        }
      }
      throw error
    })
  const tab = response.result?.tab
  if (
    tab?.type !== 'terminal' ||
    !tab.parentTabId ||
    (tab.status !== 'pending-handle' && (typeof tab.terminal !== 'string' || !tab.terminal.trim()))
  ) {
    throw new RuntimeClientError(
      'invalid_runtime_response',
      'The host returned no usable terminal. Check `orca terminal list` on the same host before retrying.'
    )
  }
  const { warning, startupCwdFallback } = response.result
  const identity = await readForkIdentity(
    client,
    response.result,
    worktree,
    _meta.runtimeId,
    chat.orcaSessionId
  )
  const result = {
    sourceSessionId: chat.orcaSessionId,
    worktreeId: place.worktreeId,
    ...identity,
    ...(warning && { warning }),
    ...(startupCwdFallback && { startupCwdFallback })
  }
  printResult({ ...response, result }, json, ({ handle, tabId, providerSessionId }) =>
    [
      handle
        ? `Opened terminal ${handle}.`
        : `Created tab ${tabId}. Its terminal handle is pending.`,
      providerSessionId
        ? `Provider session ${providerSessionId}`
        : 'The new provider session ID is not yet available.',
      ...(warning ? ['The desktop could not show the new tab.'] : []),
      ...(startupCwdFallback
        ? ['The saved folder was unavailable. The terminal opened at the workspace root.']
        : [])
    ].join('\n')
  )
}

// Some CLIs assign their fork ID after startup. Never repeat a successful create to discover it.
async function readForkIdentity(
  client: HandlerContext['client'],
  created: RuntimeMobileSessionCreateTerminalResult,
  worktree: string,
  preflightRuntimeId: string,
  sourceSessionId: string
) {
  const initial = created.tab
  let tab = initial
  const providerId = () => {
    if (created.forkedProviderSessionId) {
      return created.forkedProviderSessionId
    }
    const status = tab.agentStatus
    const pane = typeof status?.paneKey === 'string' && parsePaneKey(status.paneKey)
    if (
      !status?.providerSession ||
      !pane ||
      pane.tabId !== initial.parentTabId ||
      pane.leafId !== initial.leafId ||
      status.resumeRetired ||
      status.restoredUnconfirmed ||
      status.terminalResumeEligible === false ||
      status.executionHost === 'shared' ||
      tab.launchAttested === false ||
      status.launchAttested === false ||
      status.orcaSessionId === sourceSessionId ||
      (status.terminalHandle && status.terminalHandle !== tab.terminal) ||
      (initial.launchAgent && status.agentType !== initial.launchAgent)
    ) {
      return null
    }
    const id = status.providerSession.id
    return typeof id === 'string' && id.trim() ? id : null
  }
  for (const ms of [750, 1750]) {
    if ((tab.terminal && providerId()) || !initial.incarnationId) {
      break
    }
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
    const current = snapshot.result.tabs.find((entry) => entry?.id === initial.id)
    if (
      current?.type !== 'terminal' ||
      current.incarnationId !== initial.incarnationId ||
      (tab.ptyId && current.ptyId !== tab.ptyId) ||
      (tab.terminal && current.terminal !== tab.terminal)
    ) {
      break
    }
    tab = current
  }
  return { handle: tab.terminal, tabId: initial.parentTabId, providerSessionId: providerId() }
}
