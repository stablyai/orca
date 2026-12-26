import { useEffect } from 'react'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import {
  areNativeChatComposerDraftsLoaded,
  listNativeChatComposerDraftScopes
} from '@/store/native-chat/drafts/native-chat-composer-draft-listing'
import { hydrateNativeChatComposerDrafts } from '@/store/native-chat/drafts/native-chat-composer-draft-load'
import { deleteNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-removal'
import {
  NO_START_PAGES,
  type SavedStartPage,
  type StartPages,
  type StartPageState
} from '@/store/slices/ui/start-page-state'
import { subscribeAppStoreKeys, useAppStoreKey } from '@/store/use-app-store-keys'
import { START_PAGE_DRAFT_SCOPE_PREFIX } from '../../../../shared/native-chat/input/drafts/draft-namespace'
import { isPlainRecord } from '../../../../shared/validation/plain-record'
import { claimStartPage, ownStartPage, releaseStartPage } from './start-page-claims'

// One entry for each page, so windows never overwrite each other's.
const ENTRIES = 'orca:startPageDraft:v1:'
const SAVE_DELAY_MS = 250

const openPages = (): StartPages => useAppStore.getState().startPages
const entryNames = (prefix: string): string[] =>
  Object.keys(localStorage).filter((name) => name.startsWith(prefix))

function readEntry(name: string, key: string): SavedStartPage | null {
  let value: unknown
  try {
    value = JSON.parse(localStorage.getItem(name) ?? '')
  } catch {
    return null
  }
  if (!isPlainRecord(value) || typeof value.text !== 'string' || !isPlainRecord(value.resume)) {
    return null
  }
  const { text, repoId, projectGroupId } = value
  // A project window's page stayed in its project; here any can be picked.
  const { lockProject: _lockProject, ...resume } = value.resume
  return {
    key,
    createdAt: typeof value.createdAt === 'number' ? value.createdAt : 0,
    draft: {
      text,
      repoId: typeof repoId === 'string' ? repoId : null,
      projectGroupId: typeof projectGroupId === 'string' ? projectGroupId : null,
      resume,
      ...(value.startsTerminal === true ? { startsTerminal: true } : {})
    }
  }
}

function writeEntry(name: string, page: StartPageState): void {
  try {
    localStorage.setItem(name, JSON.stringify({ ...page.draft, createdAt: page.createdAt }))
  } catch (error) {
    console.warn('[start-page] a draft could not be saved; it lasts until Orca quits', error)
  }
}

const isWorthSaving = (page: StartPageState | undefined): page is StartPageState =>
  page !== undefined && page.draft.text !== '' && !page.discarded

/** Saves this window's pages as they change. Returns what ends that and writes the last changes. */
function savePages(prefix: string): () => void {
  let known = NO_START_PAGES
  const unsaved = new Set<string>()
  let timer: ReturnType<typeof setTimeout> | undefined
  const flush = (): void => {
    clearTimeout(timer)
    timer = undefined
    for (const page of known) {
      if (unsaved.has(page.key)) {
        writeEntry(prefix + page.key, page)
      }
    }
    unsaved.clear()
  }
  const sync = (): void => {
    const before = known
    known = openPages()
    let left = false
    for (const old of before) {
      const page = known.find(({ key }) => key === old.key)
      if (!isWorthSaving(page)) {
        unsaved.delete(old.key)
        localStorage.removeItem(prefix + old.key)
      }
      if (!page) {
        releaseStartPage(old.key)
      }
      left ||= old.shown && page?.shown === false
    }
    for (const page of known) {
      const old = before.find(({ key }) => key === page.key)
      if (!old) {
        ownStartPage(page.key)
      }
      // One that just appeared and rests came from its entry.
      const isChanged = old ? old.draft !== page.draft || old.discarded : !page.resting
      if (isChanged && isWorthSaving(page)) {
        unsaved.add(page.key)
      }
    }
    if (left) {
      flush()
    } else if (unsaved.size > 0) {
      timer ??= setTimeout(flush, SAVE_DELAY_MS)
    }
  }
  const onHide = (): void => {
    if (document.visibilityState === 'hidden') {
      flush()
    }
  }
  const onLeave = (): void => {
    // Nothing can undo a discard any more.
    known.filter((page) => page.discarded).forEach(({ id }) => appStoreActions.closeStartPage(id))
    flush()
  }
  sync()
  const unsubscribe = subscribeAppStoreKeys(['startPages'], sync)
  document.addEventListener('visibilitychange', onHide)
  window.addEventListener('beforeunload', flush)
  window.addEventListener('pagehide', onLeave)
  return () => {
    unsubscribe()
    document.removeEventListener('visibilitychange', onHide)
    window.removeEventListener('beforeunload', flush)
    window.removeEventListener('pagehide', onLeave)
    flush()
  }
}

/** Brings back the pages no other window has open. */
async function restorePages(prefix: string, isStopped: () => boolean): Promise<void> {
  const saved = await Promise.all(
    entryNames(prefix).map(async (name) => {
      const key = name.slice(prefix.length)
      if (!(await claimStartPage(key))) {
        return []
      }
      // Read once it is this window's: the one that had it may have changed it until then.
      return readEntry(name, key) ?? []
    })
  )
  if (!isStopped()) {
    appStoreActions.restoreStartPages(saved.flat())
  }
}

/** A task whose page is gone, such as one discarded right before a crash. */
function isOrphan(key: string): boolean {
  return (
    !openPages().some((page) => page.key === key) &&
    !entryNames(ENTRIES).some((name) => name.endsWith(`:${key}`))
  )
}

async function deleteOrphanTasks(): Promise<void> {
  await hydrateNativeChatComposerDrafts()
  if (!areNativeChatComposerDraftsLoaded()) {
    return
  }
  await Promise.all(
    listNativeChatComposerDraftScopes(START_PAGE_DRAFT_SCOPE_PREFIX).map(async (scope) => {
      const key = scope.slice(START_PAGE_DRAFT_SCOPE_PREFIX.length)
      if (!isOrphan(key) || !(await claimStartPage(key))) {
        return
      }
      if (isOrphan(key)) {
        deleteNativeChatComposerDraft(scope)
      }
      if (!openPages().some((page) => page.key === key)) {
        releaseStartPage(key)
      }
    })
  )
}

/** Off, or another profile: pages leave the screen and stay saved. */
function putPagesAway(): void {
  openPages().forEach(({ key }) => releaseStartPage(key))
  appStoreActions.closeStartPage('all')
}

let keptProfileId: string | null = null

/** Keeps drafts for the next run; the main window brings back the last run's as Draft rows. */
export function keepStartPages(profileId: string): () => void {
  if (keptProfileId !== null && keptProfileId !== profileId) {
    putPagesAway()
  }
  keptProfileId = profileId
  const prefix = `${ENTRIES}${profileId}:`
  let stopped = false
  const stopSaving = savePages(prefix)
  const restore = async (): Promise<void> => {
    await restorePages(prefix, () => stopped)
    if (!stopped) {
      await deleteOrphanTasks()
    }
  }
  const start = isMainWindow() ? setTimeout(() => void restore(), 0) : undefined
  return () => {
    stopped = true
    clearTimeout(start)
    stopSaving()
  }
}

export function useSavedStartPages(enabled: boolean): void {
  const profileId = useAppStoreKey('activeOrcaProfileId')
  useEffect(() => {
    if (!enabled) {
      putPagesAway()
      return
    }
    // The pages outlive this effect: development runs it again whenever the shell reappears.
    return profileId ? keepStartPages(profileId) : undefined
  }, [enabled, profileId])
}
