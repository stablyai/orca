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
import {
  applyStructuredChatEditedFilesWrites,
  type StructuredChatEditedFilesWrite
} from './structured-chat-edited-files'

/** A status projection's sleep, launch-directory, and edited-files side facts, applied in order. */
export type StructuredChatCompanionWrite =
  | ({ kind: 'slept-at' } & StructuredChatSleptAtWrite)
  | ({ kind: 'edited-files' } & StructuredChatEditedFilesWrite)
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
    const editedFilesWrites: StructuredChatEditedFilesWrite[] = []
    const directoryWrites: StructuredSessionLaunchDirectoryWrite[] = []
    for (const write of writes) {
      if (write.kind === 'slept-at') {
        sleptAtWrites.push(write)
      } else if (write.kind === 'edited-files') {
        editedFilesWrites.push(write)
      } else {
        directoryWrites.push(write)
      }
    }
    set((state) => {
      const sleptAt = sleptAtWrites.length
        ? applyStructuredChatSleptAtWrites(state.structuredChatSleptAtByPaneKey, sleptAtWrites)
        : state.structuredChatSleptAtByPaneKey
      const editedFiles = editedFilesWrites.length
        ? applyStructuredChatEditedFilesWrites(
            state.structuredChatEditedFilesByPaneKey,
            editedFilesWrites
          )
        : state.structuredChatEditedFilesByPaneKey
      const directories = directoryWrites.length
        ? applyStructuredSessionLaunchDirectoryWrites(
            state.structuredSessionLaunchDirectoryByTabId,
            directoryWrites
          )
        : state.structuredSessionLaunchDirectoryByTabId
      if (
        sleptAt === state.structuredChatSleptAtByPaneKey &&
        editedFiles === state.structuredChatEditedFilesByPaneKey &&
        directories === state.structuredSessionLaunchDirectoryByTabId
      ) {
        return state
      }
      return {
        ...(sleptAt !== state.structuredChatSleptAtByPaneKey
          ? { structuredChatSleptAtByPaneKey: sleptAt }
          : {}),
        ...(editedFiles !== state.structuredChatEditedFilesByPaneKey
          ? { structuredChatEditedFilesByPaneKey: editedFiles }
          : {}),
        ...(directories !== state.structuredSessionLaunchDirectoryByTabId
          ? { structuredSessionLaunchDirectoryByTabId: directories }
          : {})
      }
    })
  }
})
