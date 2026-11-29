import type { MobileQuickCommandLaunch } from '../../quick-commands/quick-commands'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { MobileNewTabAgentOption } from '../../../session/agent-launch/mobile-new-tab-agent-options'
import { sessionTabCreateTerminal } from '../../../session/tabs/mobile-session-tab-write-operations'

export type MobileSessionTerminalCreateOptions = MobileQuickCommandLaunch['options'] & {
  onPromptSent?: () => void
  errorToast?: string
  /** With throughEntryId, a terminal Claude chat's fork cut at that transcript entry. */
  sourceChatFork?: { sessionId: string; agent: string; throughEntryId?: string }
  /** Show the tab as a terminal even when the agent it runs would open as a chat. */
  terminalView?: boolean
  /** One of desktop's Windows shell entries; only sent to hosts that take a shell pick. */
  shell?: string
}

export function requestMobileSessionTerminalCreate(args: {
  client: RpcClient
  worktreeId: string
  afterTabId?: string
  clientMutationId: string
  agent?: MobileNewTabAgentOption['agent']
  options?: MobileQuickCommandLaunch['options']
  shell?: string
  sourceChatFork?: { sessionId: string; throughEntryId?: string }
  viewMode?: 'chat'
}) {
  const {
    client,
    worktreeId,
    afterTabId,
    clientMutationId,
    agent,
    options,
    shell,
    sourceChatFork,
    viewMode
  } = args
  const params = {
    worktree: `id:${worktreeId}`,
    afterTabId,
    clientMutationId,
    ...(options?.startupCommand ? { command: options.startupCommand } : {}),
    ...(options?.startupCommandDelivery
      ? { startupCommandDelivery: options.startupCommandDelivery }
      : {}),
    ...(options?.agentPrompt ? { agentPrompt: options.agentPrompt } : {}),
    ...(agent ? { agent } : {}),
    ...(shell ? { shell } : {}),
    ...(sourceChatFork
      ? {
          sourceChatFork: {
            sessionId: sourceChatFork.sessionId,
            ...(sourceChatFork.throughEntryId
              ? { throughEntryId: sourceChatFork.throughEntryId }
              : {})
          }
        }
      : {}),
    ...(viewMode ? { viewMode } : {}),
    activate: false,
    select: true,
    navigation: 'caller' as const
  }
  return sourceChatFork
    ? sessionTabCreateTerminal.request(client, params, { timeoutMs: 120_000 })
    : sessionTabCreateTerminal.request(client, params)
}
