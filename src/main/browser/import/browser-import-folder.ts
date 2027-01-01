import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import { retainImportSelection } from './browser-import-selection'
import type {
  BrowserImportFolderChoice,
  BrowserImportFolderCounts,
  BrowserImportFolderPreview,
  BrowserImportFolderProfile
} from '#shared/browser/import/browser-data-import-types'
import { readForeignBrowserHistory } from '../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import type { BrowserHistorySqliteReadResult } from '../../foreign-sqlite-readers/browser-history-result'
import { isTeamBrowserExtensionsBlocked } from '../browser-team-policy'
import { isBrowserExtensionSupportEnabled } from '../extensions/browser-extension-support'
import {
  classifyChromiumProfileExtensions,
  readExtensionSettingsMap,
  type DiscoveredChromiumExtension
} from './browser-extensions-discovery'
import {
  discoverImportFolder,
  folderBrowserLabel,
  folderHistorySource,
  isCurrentFolderProfile,
  type FolderCandidate
} from './browser-import-folder-discovery'

type PreparedProfile = {
  preview: BrowserImportFolderPreview
  name: string
  history?: Extract<BrowserHistorySqliteReadResult, { status: 'ok' }>
  extensions: DiscoveredChromiumExtension[]
}

type PendingPreview = {
  id: string
  task: Promise<BrowserImportFolderPreview>
  historyStarted?: boolean
}

type FolderSelection = {
  destination: string
  candidates: Map<string, FolderCandidate>
  counts: Map<string, BrowserImportFolderCounts>
  prepared: Map<string, PreparedProfile>
  pendingCount?: PendingPreview & { queuedReview?: boolean }
  pendingReview?: PendingPreview
  release: () => void
}

const MAX_FOLDER_EXTENSIONS = 100
const selections = new WeakMap<Electron.WebContents, FolderSelection>()
const expired: BrowserImportFolderPreview = { historyCount: 0, extensions: [], issue: 'expired' }

export async function selectImportFolder(
  owner: Electron.WebContents,
  destination: string,
  directory: string,
  signal: AbortSignal
): Promise<BrowserImportFolderChoice> {
  if (signal.aborted || owner.isDestroyed()) {
    return { status: 'canceled' }
  }
  const found = await discoverImportFolder(directory, signal)
  if (signal.aborted || owner.isDestroyed()) {
    return { status: 'canceled' }
  }
  if (!Array.isArray(found)) {
    return found
  }
  selections.get(owner)?.release()
  const candidates = new Map<string, FolderCandidate>()
  const profiles: BrowserImportFolderProfile[] = found.map((candidate) => {
    const id = randomUUID()
    candidates.set(id, candidate)
    return {
      id,
      name: candidate.name,
      directoryLabel: basename(candidate.directory),
      format: candidate.format
    }
  })
  const release = retainImportSelection(owner, [...candidates.keys()], () =>
    selections.delete(owner)
  )
  selections.set(owner, {
    destination,
    candidates,
    counts: new Map(),
    prepared: new Map(),
    release
  })
  return {
    status: 'selected',
    profiles,
    path: directory,
    browserLabel: folderBrowserLabel(directory, found[0])
  }
}

// Queue only bounded worker reads so stale work does not consume the next selection’s timeout.
const historyReads = new WeakMap<Electron.WebContents, Promise<void>>()

async function prepareHistory(
  owner: Electron.WebContents,
  candidate: FolderCandidate,
  id: string,
  countsOnly: boolean,
  currentPreview: () => boolean
): Promise<
  Pick<PreparedProfile, 'history'> &
    Partial<Pick<BrowserImportFolderPreview, 'historyCount' | 'issue'>>
> {
  await historyReads.get(owner)
  if (!currentPreview()) {
    return {}
  }
  const source = await folderHistorySource(candidate)
  if (!source || 'issue' in source) {
    return source ?? {}
  }
  if (!currentPreview()) {
    return {}
  }
  const pending = selections.get(owner)?.[countsOnly ? 'pendingCount' : 'pendingReview']
  if (pending) {
    pending.historyStarted = true
  }
  const read = readForeignBrowserHistory(source.path, candidate.format, source.identity, {
    rendererId: owner.id,
    folderId: id,
    purpose: countsOnly ? 'preview' : 'import'
  })
  historyReads.set(
    owner,
    read.then(() => undefined).catch(() => undefined)
  )
  const history = await read
  if (history.status !== 'ok' && history.status !== 'count') {
    return { issue: history.status === 'locked' ? 'locked' : 'unreadable' }
  }
  const current = await folderHistorySource(candidate)
  if (
    !current ||
    !('path' in current) ||
    current.dev !== source.dev ||
    current.ino !== source.ino ||
    (!source.ino && current.identity.database !== source.identity.database)
  ) {
    return { issue: 'unreadable' }
  }
  if (history.status === 'count') {
    return countsOnly ? { historyCount: history.count } : { issue: 'unreadable' }
  }
  return { history, historyCount: history.entries.length }
}

async function prepareExtensions(
  candidate: FolderCandidate
): Promise<Pick<PreparedProfile, 'extensions'> & Pick<BrowserImportFolderPreview, 'issue'>> {
  if (candidate.format !== 'chromium' || isTeamBrowserExtensionsBlocked()) {
    return { extensions: [] }
  }
  const settings = await readExtensionSettingsMap(candidate.directory)
  if (!settings) {
    return { extensions: [] }
  }
  // Only Web Store IDs. Never resolve manifests, icons or localization files from this folder.
  const discovered = await classifyChromiumProfileExtensions(settings)
  const extensions = discovered.filter((entry) => entry.kind === 'installable')
  if (extensions.length > MAX_FOLDER_EXTENSIONS) {
    return { extensions: [], issue: 'too-many-extensions' }
  }
  if (extensions.length && !isBrowserExtensionSupportEnabled()) {
    return { extensions: [], issue: 'extensions-off' }
  }
  return { extensions }
}

export async function previewImportFolderCounts(
  owner: Electron.WebContents,
  id: string
): Promise<BrowserImportFolderCounts> {
  const selection = selections.get(owner)
  if (selection?.candidates.has(id)) {
    // Only the profile list asks for counts. Back cancels work still waiting to read history.
    if (selection.pendingCount) {
      delete selection.pendingCount.queuedReview
    }
    const review = selection.pendingReview
    if (review && !review.historyStarted) {
      delete selection.pendingReview
    } else if (review?.historyStarted) {
      void consumePreview(selection, 'pendingReview', review.task)
    }
  }
  const counts = selection?.counts.get(id)
  if (counts) {
    return counts
  }
  const { historyCount, extensions, issue } = await previewImportFolder(owner, id, 'counts')
  return { historyCount, extensionCount: extensions.length, issue }
}

function needsHistory(profile: PreparedProfile): boolean {
  return profile.preview.historyCount > 0 && !profile.history
}

type PreviewMode = 'counts' | 'review' | 'finish-count' | 'allow-pending'

async function consumePreview(
  selection: FolderSelection,
  slot: 'pendingCount' | 'pendingReview',
  task: Promise<BrowserImportFolderPreview>
): Promise<BrowserImportFolderPreview> {
  try {
    return await task
  } finally {
    if (selection[slot]?.task === task) {
      delete selection[slot]
    }
  }
}

export async function previewImportFolder(
  owner: Electron.WebContents,
  id: string,
  mode: PreviewMode = 'review'
): Promise<BrowserImportFolderPreview> {
  const countsOnly = mode === 'counts'
  const selection = selections.get(owner)
  const candidate = selection?.candidates.get(id)
  if (!selection || !candidate) {
    return expired
  }
  const count = selection.pendingCount
  const review = selection.pendingReview
  if (review?.id === id) {
    return consumePreview(selection, 'pendingReview', review.task)
  }
  if (count?.id === id && countsOnly) {
    return consumePreview(selection, 'pendingCount', count.task)
  }
  if (!countsOnly || !review?.historyStarted) {
    delete selection.pendingReview
  }
  if (count) {
    delete count.queuedReview
    // Let a sibling finish once its worker read has started. Its metadata can finish independently.
    if (count.id !== id && (countsOnly || !count.historyStarted)) {
      delete selection.pendingCount
    }
  }
  const cached = selection.prepared.get(id)
  if (cached && !cached.preview.issue) {
    selection.prepared.delete(id)
    selection.prepared.set(id, cached)
    if (countsOnly || !needsHistory(cached)) {
      return cached.preview
    }
    if (mode === 'allow-pending' && selection.pendingCount) {
      return { ...cached.preview, pendingHistory: true }
    }
  }
  if (count?.id === id) {
    count.queuedReview = true
    const preview = await count.task
    if (!count.queuedReview || selections.get(owner) !== selection) {
      return expired
    }
    if (!preview.historyCount) {
      return preview
    }
    return previewImportFolder(owner, id, preview.issue ? 'finish-count' : mode)
  }
  const slot = countsOnly ? 'pendingCount' : 'pendingReview'
  const task: Promise<BrowserImportFolderPreview> = prepareFolderProfile(
    owner,
    selection,
    candidate,
    id,
    mode,
    () => selections.get(owner) === selection && selection[slot]?.task === task
  )
  selection[slot] = { id, task }
  if (mode === 'allow-pending' && cached && !cached.preview.issue) {
    // Fast cache hits need one reply. A slow copy can show the checklist before Import is ready.
    const delay = Promise.withResolvers<null>()
    const timer = setTimeout(() => delay.resolve(null), 80)
    try {
      if ((await Promise.race([task, delay.promise])) === null) {
        return selections.get(owner) === selection && selection[slot]?.task === task
          ? { ...cached.preview, pendingHistory: true }
          : expired
      }
    } finally {
      clearTimeout(timer)
    }
  }
  return consumePreview(selection, slot, task)
}

async function prepareFolderProfile(
  owner: Electron.WebContents,
  selection: FolderSelection,
  candidate: FolderCandidate,
  id: string,
  mode: PreviewMode,
  currentPreview: () => boolean
): Promise<BrowserImportFolderPreview> {
  const cached = selection.prepared.get(id)
  const recount = mode === 'counts' && cached?.history !== undefined
  function failed(preview: BrowserImportFolderPreview): BrowserImportFolderPreview {
    if (currentPreview()) {
      selection.counts.delete(id)
      selection.prepared.delete(id)
    }
    return preview
  }
  if (cached?.preview.issue && !recount) {
    selection.prepared.delete(id)
  }
  try {
    if (!(await isCurrentFolderProfile(candidate)) || !currentPreview()) {
      return failed(expired)
    }
    const [
      { history, historyCount = 0, issue: historyIssue },
      { extensions, issue: extensionIssue }
    ] = await Promise.all([
      prepareHistory(owner, candidate, id, mode === 'counts', currentPreview).catch(() => ({
        history: undefined,
        historyCount: 0,
        issue: 'unreadable' as const
      })),
      // Joining an ongoing read shares its warning. A later selection retries it.
      cached && needsHistory(cached) && (!cached.preview.issue || mode === 'finish-count')
        ? { extensions: cached.extensions, issue: cached.preview.issue }
        : prepareExtensions(candidate).catch(() => ({
            extensions: [],
            issue: 'unreadable' as const
          }))
    ])
    if (!(await isCurrentFolderProfile(candidate)) || !currentPreview()) {
      return failed(expired)
    }
    const extensionCount = extensions.length
    const issue =
      historyIssue ?? extensionIssue ?? (!historyCount && !extensionCount ? 'empty' : undefined)
    const preview: BrowserImportFolderPreview = {
      historyCount,
      extensions: extensions.map(({ id, name }) => ({ id, name })),
      issue
    }
    if (issue) {
      selection.counts.delete(id)
    } else {
      selection.counts.set(id, { historyCount, extensionCount })
    }
    // Refresh a warning in the list without replacing a reviewed snapshot with just a count.
    if (recount && historyCount) {
      return preview
    }
    selection.prepared.delete(id)
    if (selection.prepared.size >= 3) {
      const oldest = selection.prepared.keys().next().value
      if (oldest) {
        selection.prepared.delete(oldest)
      }
    }
    selection.prepared.set(id, { preview, name: candidate.name, history, extensions })
    return preview
  } catch {
    return failed({ historyCount: 0, extensions: [], issue: 'unreadable' })
  }
}

export function preparedImportFolder(
  owner: Electron.WebContents,
  destination: string,
  id: string | undefined
): PreparedProfile | null {
  const selection = selections.get(owner)
  const profile = id && selection?.destination === destination ? selection.prepared.get(id) : null
  return profile && !needsHistory(profile) ? profile : null
}
