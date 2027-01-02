import { createContext } from 'react'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { classifyRuntimeEnvironmentHost } from '#shared/remote-runtime/host-catalog/runtime-environment-host-kind'

export type MovableChat = { sessionId: string; target: RuntimeClientTarget; agent: AgentType }

/** The chat this pane can move to another computer; null for bots, groups, workers and terminals. */
export const NativeChatMoveContext = createContext<MovableChat | null>(null)
export const NativeChatMoveHostsContext = createContext<ReadonlySet<string>>(new Set())

/** SSH hosts and WSL can't take a chat yet. */
export const isMoveHost = (
  environment: Parameters<typeof classifyRuntimeEnvironmentHost>[0]
): boolean => classifyRuntimeEnvironmentHost(environment).kind === 'network'

// Until this build advertises that it can move chats, the name stays plain text.
export const CHAT_MOVE_OFFERED: boolean = false
