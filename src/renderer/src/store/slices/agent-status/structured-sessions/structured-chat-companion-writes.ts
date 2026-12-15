import type { StateCreator } from 'zustand'
import type { AppState } from '../../../types'
import type { AgentType } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { defaultAgentChatLabel } from '../../../../../../shared/agent-session/conversation-naming/agent-session-chat-label'
import { findTabAndWorktree, patchTab } from '../../tabs/tab-group-state'
import {
  applyStructuredChatSleptAtWrites,
  type StructuredChatSleptAtWrite
} from './structured-chat-slept-at'
import {
  applyStructuredSessionLaunchDirectoryWrites,
  type StructuredSessionLaunchDirectoryWrite
} from './structured-session-launch-directories'

type StructuredChatAgentWrite = { kind: 'chat-agent'; tabId: string; agent: AgentType }

/** A status projection's sleep, launch-directory and provider side facts, applied in order. */
export type StructuredChatCompanionWrite =
  | ({ kind: 'slept-at' } & StructuredChatSleptAtWrite)
  | StructuredSessionLaunchDirectoryWrite
  | StructuredChatAgentWrite

/** Follow the host's provider after a switch; only an untouched default label is renamed with it. */
export function applyStructuredChatAgentWrites(
  tabsByWorktree: Record<string, Tab[]>,
  writes: readonly StructuredChatAgentWrite[]
): Record<string, Tab[]> {
  let next = tabsByWorktree
  for (const { tabId, agent } of writes) {
    const tab = findTabAndWorktree(next, tabId)?.tab
    if (!tab || tab.agentSessionAgent === agent) {
      continue
    }
    const defaultLabel =
      !tab.customLabel && tab.label === defaultAgentChatLabel(tab.agentSessionAgent)
    next =
      patchTab(next, tabId, {
        agentSessionAgent: agent,
        ...(defaultLabel ? { label: defaultAgentChatLabel(agent) } : {})
      })?.unifiedTabsByWorktree ?? next
  }
  return next
}

export type StructuredChatCompanionWritesSlice = {
  /** One store write per projection, so a reconnect snapshot does not notify once per chat. */
  applyStructuredChatCompanionWrites: (writes: readonly StructuredChatCompanionWrite[]) => void
}

export const createStructuredChatCompanionWritesSlice: StateCreator<
  AppState,
  [],
  [],
  StructuredChatCompanionWritesSlice
> = (set) => ({
  applyStructuredChatCompanionWrites: (writes) => {
    if (!writes.length) {
      return
    }
    const sleptAtWrites: StructuredChatSleptAtWrite[] = []
    const directoryWrites: StructuredSessionLaunchDirectoryWrite[] = []
    const agentWrites: StructuredChatAgentWrite[] = []
    for (const write of writes) {
      if (write.kind === 'slept-at') {
        sleptAtWrites.push(write)
      } else if (write.kind === 'chat-agent') {
        agentWrites.push(write)
      } else {
        directoryWrites.push(write)
      }
    }
    set((state) => {
      const sleptAt = sleptAtWrites.length
        ? applyStructuredChatSleptAtWrites(state.structuredChatSleptAtByPaneKey, sleptAtWrites)
        : state.structuredChatSleptAtByPaneKey
      const directories = directoryWrites.length
        ? applyStructuredSessionLaunchDirectoryWrites(
            state.structuredSessionLaunchDirectoryByTabId,
            directoryWrites
          )
        : state.structuredSessionLaunchDirectoryByTabId
      const tabs = agentWrites.length
        ? applyStructuredChatAgentWrites(state.unifiedTabsByWorktree, agentWrites)
        : state.unifiedTabsByWorktree
      if (
        sleptAt === state.structuredChatSleptAtByPaneKey &&
        directories === state.structuredSessionLaunchDirectoryByTabId &&
        tabs === state.unifiedTabsByWorktree
      ) {
        return state
      }
      return {
        ...(sleptAt !== state.structuredChatSleptAtByPaneKey
          ? { structuredChatSleptAtByPaneKey: sleptAt }
          : {}),
        ...(directories !== state.structuredSessionLaunchDirectoryByTabId
          ? { structuredSessionLaunchDirectoryByTabId: directories }
          : {}),
        ...(tabs !== state.unifiedTabsByWorktree ? { unifiedTabsByWorktree: tabs } : {})
      }
    })
  }
})
