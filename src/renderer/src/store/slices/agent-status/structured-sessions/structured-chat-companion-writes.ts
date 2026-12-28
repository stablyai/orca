import type { StateCreator } from 'zustand'
import type { AppState } from '../../../types'
import {
  applyStructuredChatSleptAtWrites,
  type StructuredChatSleptAtWrite
} from './structured-chat-slept-at'
import {
  applyStructuredSessionLaunchDirectoryWrites,
  type StructuredSessionLaunchDirectoryWrite
} from './structured-session-launch-directories'

/** Side facts and targeted display refreshes from one host status batch. */
export type StructuredChatCompanionWrite =
  | { kind: 'sidebar-visibility'; paneKey: string }
  | ({ kind: 'slept-at' } & StructuredChatSleptAtWrite)
  | StructuredSessionLaunchDirectoryWrite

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
    const visibility: string[] = []
    const sleptAtWrites: StructuredChatSleptAtWrite[] = []
    const directoryWrites: StructuredSessionLaunchDirectoryWrite[] = []
    for (const write of writes) {
      if (write.kind === 'sidebar-visibility') {
        visibility.push(write.paneKey)
      } else if (write.kind === 'slept-at') {
        sleptAtWrites.push(write)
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
      if (
        !visibility.length &&
        sleptAt === state.structuredChatSleptAtByPaneKey &&
        directories === state.structuredSessionLaunchDirectoryByTabId
      ) {
        return state
      }
      return {
        ...(visibility.length
          ? { agentStatusByPaneKey: state.agentStatusByPaneKey.refresh(visibility) }
          : {}),
        ...(sleptAt !== state.structuredChatSleptAtByPaneKey
          ? { structuredChatSleptAtByPaneKey: sleptAt }
          : {}),
        ...(directories !== state.structuredSessionLaunchDirectoryByTabId
          ? { structuredSessionLaunchDirectoryByTabId: directories }
          : {})
      }
    })
  }
})
