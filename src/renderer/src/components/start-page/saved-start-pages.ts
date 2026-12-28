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
  currentStartPage,
  subscribeStartPageDrafts,
  type SavedStartPage,
  type StartPages,
  type StartPageState
} from '@/store/slices/ui/start-page-state'
import { subscribeAppStoreKeys, useAppStoreKey } from '@/store/use-app-store-keys'
import { START_PAGE_DRAFT_SCOPE_PREFIX } from '#shared/native-chat/input/drafts/draft-namespace'
import { isPlainRecord } from '#shared/validation/plain-record'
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
    openedAt: typeof value.openedAt === 'number' ? value.openedAt : 0,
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
    localStorage.setItem(name, JSON.stringify({ ...page.draft, openedAt: page.openedAt }))
  } catch (error) {
    console.warn('[start-page] a draft could not be saved; it lasts until Orca quits', error)
  }
}

const isWorthSaving = (page: StartPageState | undefined): page is StartPageState =>
  page !== undefined && page.draft.text !== ''

/** Saves this window's pages as they change. Returns what ends that and writes the last changes. */
function savePages(prefix: string): () => void {
  let known = new Map<string, StartPageState>()
  const unsaved = new Set<string>()
  let timer: ReturnType<typeof setTimeout> | undefined
  const flush = (): void => {
    clearTimeout(timer)
    timer = undefined
    for (const key of unsaved) {
      const page = known.get(key)
      if (page) {
        writeEntry(prefix + page.key, page)
      }
    }
    unsaved.clear()
  }
  const update = (page: StartPageState, old?: StartPageState): void => {
    if (!old) {
      ownStartPage(page.key)
    }
    if (!isWorthSaving(page)) {
      if (isWorthSaving(old)) {
        unsaved.delete(old.key)
        localStorage.removeItem(prefix + old.key)
      }
    } else if (old ? old.draft !== page.draft || old.openedAt !== page.openedAt : !page.resting) {
      unsaved.add(page.key)
    }
  }
  const schedule = (): void => {
    if (unsaved.size > 0) {
      timer ??= setTimeout(flush, SAVE_DELAY_MS)
    }
  }
  const sync = (): void => {
    const before = known
    known = new Map()
    let left = false
    for (const stored of openPages()) {
      const page = currentStartPage(stored)
      const old = before.get(page.key)
      known.set(page.key, page)
      if (old !== page) {
        update(page, old)
        left ||= !!old?.shown && !page.shown
      }
    }
    for (const [key, old] of before) {
      if (!known.has(key)) {
        unsaved.delete(key)
        if (isWorthSaving(old)) {
          localStorage.removeItem(prefix + key)
        }
        releaseStartPage(key)
      }
    }
    if (left) {
      flush()
    } else {
      schedule()
    }
  }
  const onHide = (): void => {
    if (document.visibilityState === 'hidden') {
      flush()
    }
  }
  sync()
  const stopDrafts = subscribeStartPageDrafts((page) => {
    const old = known.get(page.key)
    if (old) {
      update(page, old)
      known.set(page.key, page)
      schedule()
    }
  })
  const unsubscribe = subscribeAppStoreKeys(['startPages'], sync)
  document.addEventListener('visibilitychange', onHide)
  window.addEventListener('beforeunload', flush)
  window.addEventListener('pagehide', flush)
  return () => {
    stopDrafts()
    unsubscribe()
    document.removeEventListener('visibilitychange', onHide)
    window.removeEventListener('beforeunload', flush)
    window.removeEventListener('pagehide', flush)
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

/** A task whose page is gone, such as one closed right before a crash. */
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

/** Keeps drafts for the next run; the main window brings back the last run's. */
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
