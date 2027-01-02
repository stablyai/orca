import * as z from 'zod'
import { chatPaneKey } from '../../../../src/shared/agent-session/view/chat-pane-address'
import {
  aiVaultHistoryAgents,
  isAiVaultAgent,
  isAiVaultSessionResumableContent,
  type AiVaultSession
} from '../../../../src/shared/ai-vault/contracts/ai-vault-types'
import {
  sessionTabPaneKey,
  terminalTabPaneKey
} from '../../../../src/shared/remote-runtime/session-graph/session-tab-pane-key'
import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import type { ClosedThread } from '../../../../src/shared/threads/thread-wire'
import { splitWorktreeIdForFilesystem } from '../../../../src/shared/worktree/id'
import { mobileAiVaultScanScopeArgs } from '../../agent-history/agent-history-scope-paths'
import { aiVaultResumeRefusalText } from '../../agent-history/ai-vault-resume-preparation'
import { agentHistorySessionScan } from '../../agent-history/mobile-agent-history-operations'
import {
  createHistoryResumeMutations,
  resumeHistorySessionInTerminal
} from '../../agent-history/resume-history-session'
import { translate } from '../../i18n/mobile-i18n'
import { mobileStructuredSessionOpenMessage } from '../../session/native-chat/agent-session/mobile-structured-session-open-message'
import { activateMobileSessionTab } from '../../session/tabs/mobile-session-tab-activation'
import { openMobileStructuredSession } from '../../session/native-chat/agent-session/open-mobile-structured-session'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { mobileAgentHostKey } from '../mobile-agent-host-context'
import { threadRowKey } from '../agent-list-rows'
import type { ThreadAddress } from './row-thread'
import { interpretOrThrowRefusalMessage } from '../../transport/rpc/rpc-refusal-message'

const HISTORY_LIMIT = 500

// Kept across taps, so one tried again after a lost reply doesn't open a second terminal.
const mutations = createHistoryResumeMutations()

// Until the lists show its tab, its row still reads as closed, and another tap would open a second one.
const REOPENED_HOLDS_MS = 10_000
const reopening = new Map<
  string,
  /** `until`: never while it runs. */
  { of: ThreadAddress; result: Promise<ReopenedThread>; until: number }
>()

/** Its tab is about to close again, so what was reopened before is gone. Returns how to take that back. */
export function forgetReopenedThread({ hostId, executionHost, id }: ThreadAddress): () => void {
  const key = threadRowKey(hostId, executionHost, id)
  const held = reopening.get(key)
  reopening.delete(key)
  return () => {
    if (held && !reopening.has(key)) {
      reopening.set(key, held)
    }
  }
}

export type ReopenedThread =
  | { kind: 'opened'; worktreeId: string; paneKey: string | undefined }
  | { kind: 'failed'; message: string }

type Reopening = {
  /** The client of the computer that runs it. */
  client: RpcClient
  thread: ClosedThread
}

/** Brings back a thread whose tab is gone, once however often it is asked for. */
export async function reopenThread(of: ThreadAddress, args: Reopening): Promise<ReopenedThread> {
  const key = threadRowKey(of.hostId, of.executionHost, of.id)
  const earlier = reopening.get(key)
  if (earlier && Date.now() < earlier.until) {
    return earlier.result
  }
  const held = { of, result: openAgain(of, args), until: Infinity }
  reopening.set(key, held)
  const { kind } = await held.result
  held.until = kind === 'opened' ? Date.now() + REOPENED_HOLDS_MS : 0
  return held.result
}

/** A thread this list no longer has is open. If it closes again, a tap reopens it anew. */
export function noteClosedThreads(
  hostId: string,
  executionHost: ExecutionHostId | undefined,
  threads: readonly ClosedThread[]
): void {
  for (const [key, { of, until }] of reopening) {
    if (
      until !== Infinity &&
      of.hostId === hostId &&
      of.executionHost === executionHost &&
      !threads.some(({ id }) => id === of.id)
    ) {
      reopening.delete(key)
    }
  }
}

const tabsReply = z.looseObject({
  tabs: z.array(
    z.looseObject({
      type: z.string(),
      id: z.string(),
      parentTabId: z.string().optional(),
      leafId: z.string().optional()
    })
  )
})

/** Starts the tab a restart of its computer left unstarted; null when it has gone since. */
async function openKeptTab(
  client: RpcClient,
  worktreeId: string,
  tabId: string
): Promise<ReopenedThread | null> {
  const reply = await activateMobileSessionTab(client, {
    worktree: `id:${worktreeId}`,
    tabId,
    notifyClients: false,
    navigation: 'caller',
    intent: 'user'
  })
  if (!reply.ok) {
    if (reply.error.message === 'tab_not_found') {
      return null
    }
    throw new Error(reply.error.message)
  }
  const tab = tabsReply.parse(reply.result).tabs.find(({ id }) => id === tabId)
  // Closed while it was starting.
  return tab ? { kind: 'opened', worktreeId, paneKey: sessionTabPaneKey(tab) } : null
}

/** A chat by its id, a terminal agent by the tab it still has or by resuming its session. */
async function openAgain(of: ThreadAddress, args: Reopening): Promise<ReopenedThread> {
  const { client, thread } = args
  try {
    if (thread.chatSessionId) {
      return await reopenChat(of, args, {
        sessionId: thread.chatSessionId,
        workspaceId: thread.worktreeId
      })
    }
    const kept = thread.tabId && (await openKeptTab(client, thread.worktreeId, thread.tabId))
    if (kept) {
      return kept
    }
    const session = await findSession(client, thread)
    if (!session || !isAiVaultSessionResumableContent(session)) {
      return {
        kind: 'failed',
        message: translate(
          'agents.threads.sessionMissing',
          'This conversation is no longer in Agent history.'
        )
      }
    }
    if (session.structuredSession) {
      return await reopenChat(of, args, session.structuredSession)
    }
    const resumed = await resumeHistorySessionInTerminal({
      client,
      session,
      worktreeId: thread.worktreeId,
      onlyThere: true,
      worktrees: [],
      mutations,
      // Seen through even if the user moves on: stopped halfway, it would leave an empty terminal.
      assertCurrentOwner: () => {}
    })
    return resumed.status === 'blocked'
      ? { kind: 'failed', message: resumed.message }
      : {
          kind: 'opened',
          worktreeId: resumed.worktreeId,
          paneKey: terminalTabPaneKey(resumed.terminal)
        }
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    return {
      kind: 'failed',
      message:
        (isAiVaultAgent(thread.agent) ? aiVaultResumeRefusalText(message, thread.agent) : null) ??
        translate('agents.threads.reopenFailed', 'Couldn’t reopen the thread.')
    }
  }
}

async function reopenChat(
  of: ThreadAddress,
  { client, thread }: Reopening,
  structuredSession: NonNullable<AiVaultSession['structuredSession']>
): Promise<ReopenedThread> {
  const result = await openMobileStructuredSession({
    client,
    source: { kind: 'history', structuredSession },
    current: () => true
  })
  if (result.kind === 'opened') {
    return {
      kind: 'opened',
      worktreeId: result.target.worktreeId,
      paneKey: chatPaneKey(result.target.sessionId)
    }
  }
  if (result.kind !== 'failed') {
    throw new Error('The chat did not open.')
  }
  const { reason, surface, workspaceKind } = result.failure
  return {
    kind: 'failed',
    message: mobileStructuredSessionOpenMessage(
      reason,
      thread.agent,
      surface,
      workspaceKind,
      undefined,
      client.getHostScope?.() ?? mobileAgentHostKey(of.hostId, of.executionHost)
    )
  }
}

async function findSession(
  client: RpcClient,
  { agent, providerSessionId, worktreeId }: ClosedThread
): Promise<AiVaultSession | undefined> {
  const path = splitWorktreeIdForFilesystem(worktreeId)?.worktreePath
  const agents: readonly string[] = isAiVaultAgent(agent) ? aiVaultHistoryAgents(agent) : [agent]
  const scope = path ? mobileAiVaultScanScopeArgs('workspace', [path]) : {}
  // An agent started after a `cd` out of the workspace is only in the unscoped list.
  for (const scoped of path ? [scope, {}] : [scope]) {
    const reply = await agentHistorySessionScan.request(client, {
      limit: HISTORY_LIMIT,
      includeArchived: true,
      ...scoped
    })
    const { sessions } = interpretOrThrowRefusalMessage(
      () => agentHistorySessionScan.interpret(reply),
      translate('agentHistory.useAgentHistoryState.loadFailed', 'Unable to load agent threads')
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as History reads them; the row found goes back to the host unchanged.
    const found = (sessions as AiVaultSession[]).find(
      (session) => session?.sessionId === providerSessionId && agents.includes(session.agent)
    )
    if (found) {
      return found
    }
  }
  return undefined
}
