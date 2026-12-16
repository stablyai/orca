import { persistedUIValuesEqual } from '../../../../../shared/collections/persisted-ui-equality'
import type { PersistedUIState } from '../../../../../shared/orca-profiles/persisted-ui-state-types'
import { mergeWebUIState, readLocalWebUIState } from './web-ui-state'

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
  write: (state: PersistedUIState) => void
): Promise<void> {
  const next = await commitRebasedFolderLayout({
    read: readLocalWebUIState,
    write,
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
    write(next)
    const after = read()
    if (persistedUIValuesEqual(after.botSidebarFolders, next.botSidebarFolders)) {
      return next
    }
  }
  throw new Error('Could not save the folder layout')
}
