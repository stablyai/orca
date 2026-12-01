import type { StateCreator } from 'zustand'
import type { AppState } from '../../../types'
import { withStructuredChatSleptAt } from './structured-chat-slept-at'
import {
  withoutStructuredSessionLaunchDirectory,
  withStructuredSessionLaunchDirectory
} from './structured-session-launch-directories'

/** A status projection's sleep, launch-directory and switched-agent side facts, applied in order. */
export type StructuredChatCompanionWrite =
  | { kind: 'slept-at'; paneKey: string; sleptAt: number | null | undefined }
  | { kind: 'launch-directory'; tabId: string; sessionId: string; launchDirectory: string }
  | { kind: 'clear-launch-directory'; tabId: string; sessionId: string }
  | { kind: 'tab-agent'; tabId: string; worktreeId: string; sessionId: string; agent: string }

export type StructuredChatCompanionWritesSlice = {
  /** One store write per projection, so a reconnect snapshot does not notify once per chat. */
  applyStructuredChatCompanionWrites: (writes: readonly StructuredChatCompanionWrite[]) => void
}

export function appendStructuredChatTabCompanionWrites(
  writes: StructuredChatCompanionWrite[],
  args: {
    tabId: string
    worktreeId: string
    sessionId: string
    tabAgent: string | undefined
    summaryAgent: string | undefined
    directory: string | undefined
    latestDirectory: string | undefined
  }
): void {
  if (args.summaryAgent && args.summaryAgent !== args.tabAgent) {
    writes.push({
      kind: 'tab-agent',
      tabId: args.tabId,
      worktreeId: args.worktreeId,
      sessionId: args.sessionId,
      agent: args.summaryAgent
    })
  }
  if (args.latestDirectory !== args.directory) {
    return
  }
  writes.push(
    args.directory
      ? {
          kind: 'launch-directory',
          tabId: args.tabId,
          sessionId: args.sessionId,
          launchDirectory: args.directory
        }
      : { kind: 'clear-launch-directory', tabId: args.tabId, sessionId: args.sessionId }
  )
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
    set((state) => {
      let sleptAt = state.structuredChatSleptAtByPaneKey
      let directories = state.structuredSessionLaunchDirectoryByTabId
      let tabsByWorktree = state.unifiedTabsByWorktree
      for (const write of writes) {
        if (write.kind === 'slept-at') {
          sleptAt = withStructuredChatSleptAt(sleptAt, write.paneKey, write.sleptAt)
        } else if (write.kind === 'launch-directory') {
          directories = withStructuredSessionLaunchDirectory(
            directories,
            write.tabId,
            write.sessionId,
            write.launchDirectory
          )
        } else if (write.kind === 'clear-launch-directory') {
          directories = withoutStructuredSessionLaunchDirectory(
            directories,
            write.tabId,
            write.sessionId
          )
        } else if (write.kind === 'tab-agent') {
          const list = tabsByWorktree[write.worktreeId]
          const index = list?.findIndex(
            (tab) => tab.id === write.tabId && tab.entityId === write.sessionId
          )
          if (
            list &&
            index !== undefined &&
            index >= 0 &&
            list[index].agentSessionAgent !== write.agent
          ) {
            const nextList = list.slice()
            nextList[index] = { ...list[index], agentSessionAgent: write.agent }
            tabsByWorktree =
              tabsByWorktree === state.unifiedTabsByWorktree
                ? { ...tabsByWorktree, [write.worktreeId]: nextList }
                : ((tabsByWorktree[write.worktreeId] = nextList), tabsByWorktree)
          }
        }
      }
      if (
        sleptAt === state.structuredChatSleptAtByPaneKey &&
        directories === state.structuredSessionLaunchDirectoryByTabId &&
        tabsByWorktree === state.unifiedTabsByWorktree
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
        ...(tabsByWorktree !== state.unifiedTabsByWorktree
          ? { unifiedTabsByWorktree: tabsByWorktree }
          : {})
      }
    })
  }
})
