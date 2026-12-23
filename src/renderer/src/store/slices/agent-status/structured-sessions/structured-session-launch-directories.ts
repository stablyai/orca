import type { StateCreator } from 'zustand'
import type { AppState } from '../../../types'

export type StructuredSessionLaunchDirectory = {
  /** The session the path was published for; a tab rebound to another session must not reuse it. */
  sessionId: string
  launchDirectory: string
}

/** Mirror host-pinned chat directories; absent uses workspace resolution except floating chats, which remain unknown until pinned. */
export type StructuredSessionLaunchDirectorySlice = {
  structuredSessionLaunchDirectoryByTabId: Record<string, StructuredSessionLaunchDirectory>
}

type LaunchDirectoriesByTabId = Record<string, StructuredSessionLaunchDirectory>

export type StructuredSessionLaunchDirectoryWrite =
  | { kind: 'launch-directory'; tabId: string; sessionId: string; launchDirectory: string }
  | { kind: 'clear-launch-directory'; tabId: string; sessionId: string }

export function applyStructuredSessionLaunchDirectoryWrites(
  byTabId: LaunchDirectoriesByTabId,
  writes: readonly StructuredSessionLaunchDirectoryWrite[]
): LaunchDirectoriesByTabId {
  let draft: LaunchDirectoriesByTabId | null = null
  for (const write of writes) {
    const target = draft ?? byTabId
    const existing = target[write.tabId]
    if (write.kind === 'launch-directory') {
      if (!write.launchDirectory) {
        if (existing) {
          draft ??= { ...byTabId }
          delete draft[write.tabId]
        }
      } else if (
        existing?.sessionId !== write.sessionId ||
        existing.launchDirectory !== write.launchDirectory
      ) {
        draft ??= { ...byTabId }
        draft[write.tabId] = {
          sessionId: write.sessionId,
          launchDirectory: write.launchDirectory
        }
      }
    } else if (existing?.sessionId === write.sessionId) {
      draft ??= { ...byTabId }
      delete draft[write.tabId]
    }
  }
  return draft ?? byTabId
}

export const createStructuredSessionLaunchDirectorySlice: StateCreator<
  AppState,
  [],
  [],
  StructuredSessionLaunchDirectorySlice
> = () => ({
  structuredSessionLaunchDirectoryByTabId: {}
})
