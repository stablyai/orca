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

/** A status projection's sleep and launch-directory side facts, applied in order. */
export type StructuredChatCompanionWrite =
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
    const sleptAtWrites: StructuredChatSleptAtWrite[] = []
    const directoryWrites: StructuredSessionLaunchDirectoryWrite[] = []
    for (const write of writes) {
      if (write.kind === 'slept-at') {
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
        sleptAt === state.structuredChatSleptAtByPaneKey &&
        directories === state.structuredSessionLaunchDirectoryByTabId
      ) {
        return state
      }
      return {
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
