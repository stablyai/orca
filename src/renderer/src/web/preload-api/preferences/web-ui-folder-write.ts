import { persistedUIValuesEqual } from '../../../../../shared/collections/persisted-ui-equality'
import type { PersistedUIState } from '../../../../../shared/orca-profiles/persisted-ui-state-types'
import { writeStoredBotSidebarFolders } from './web-ui-folder-record'
import { mergeWebUIState } from './web-ui-state'

const FOLDER_WRITE_KEYS = new Set(['botSidebarFolders', 'botSidebarFoldersBase'])
const WRITE_ATTEMPTS = 5

export const WEB_UI_FOLDER_LOCK = 'orca.web.ui.folder-layout'

export function isFolderOnlyUiWrite(updates: object): boolean {
  const present = Object.entries(updates).filter(([, value]) => value !== undefined)
  return (
    present.some(([key]) => key === 'botSidebarFolders') &&
    present.every(([key]) => FOLDER_WRITE_KEYS.has(key))
  )
}

export async function saveLocalFolderLayout(
  updates: Parameters<typeof mergeWebUIState>[1],
  read: () => PersistedUIState
): Promise<void> {
  const next = await commitRebasedFolderLayout({
    read,
    // The folder key is the only write. Other browser preferences stay in the UI record.
    write: (state) => {
      if (state.botSidebarFolders) {
        writeStoredBotSidebarFolders(state.botSidebarFolders)
      }
    },
    updates,
    lock: webUiFolderLock
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ui.set stays Promise<void> for every other writer; this reply is the layout browser storage kept.
  return { botSidebarFolders: next.botSidebarFolders } as unknown as void
}

/** Hold the folder write across tabs when the browser provides the Locks API. */
export function webUiFolderLock<T>(run: () => Promise<T>): Promise<T> {
  const locks = globalThis.navigator?.locks
  if (!locks?.request) {
    return run()
  }
  return locks.request(WEB_UI_FOLDER_LOCK, run)
}

/** Read, rebase, and write. Retry when storage changes before the write lands. */
export async function commitRebasedFolderLayout(args: {
  read: () => PersistedUIState
  write: (state: PersistedUIState) => void
  updates: Parameters<typeof mergeWebUIState>[1]
  lock?: <T>(run: () => Promise<T>) => Promise<T>
}): Promise<PersistedUIState> {
  const run = () => writeStableFolderLayout(args.read, args.write, args.updates)
  return args.lock ? args.lock(run) : run()
}

async function writeStableFolderLayout(
  read: () => PersistedUIState,
  write: (state: PersistedUIState) => void,
  updates: Parameters<typeof mergeWebUIState>[1]
): Promise<PersistedUIState> {
  for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt += 1) {
    const before = read()
    const next = mergeWebUIState(before, updates)
    const mid = read()
    if (!persistedUIValuesEqual(mid.botSidebarFolders, before.botSidebarFolders)) {
      continue
    }
    // Other fields come from the later read, so a preference saved between the reads is kept.
    const stamped = { ...mid, botSidebarFolders: next.botSidebarFolders }
    write(stamped)
    const after = read()
    if (persistedUIValuesEqual(after.botSidebarFolders, next.botSidebarFolders)) {
      return stamped
    }
  }
  throw new Error('Could not save the folder layout')
}
