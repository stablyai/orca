import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import { retainImportSelection } from './browser-import-selection'
import type {
  BrowserImportFolderChoice,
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

type FolderSelection = {
  destination: string
  candidates: Map<string, FolderCandidate>
  prepared: Map<string, PreparedProfile>
  pending: Map<string, Promise<BrowserImportFolderPreview>>
  release: () => void
}

const MAX_FOLDER_EXTENSIONS = 100
const latestSearch = new WeakMap<Electron.WebContents, symbol>()
const selections = new WeakMap<Electron.WebContents, FolderSelection>()
const expired: BrowserImportFolderPreview = { historyCount: 0, extensions: [], issue: 'expired' }

export async function selectImportFolder(
  owner: Electron.WebContents,
  destination: string,
  directory: string
): Promise<BrowserImportFolderChoice> {
  // Reading a newly pasted path can finish before the previous search.
  const search = Symbol()
  latestSearch.set(owner, search)
  const found = await discoverImportFolder(directory)
  if (!Array.isArray(found)) {
    return found
  }
  if (owner.isDestroyed() || latestSearch.get(owner) !== search) {
    return { status: 'canceled' }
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
    prepared: new Map(),
    pending: new Map(),
    release
  })
  return {
    status: 'selected',
    profiles,
    path: directory,
    browserLabel: folderBrowserLabel(directory, found[0])
  }
}

async function prepareHistory(
  candidate: FolderCandidate
): Promise<Pick<PreparedProfile, 'history'> & Pick<BrowserImportFolderPreview, 'issue'>> {
  const source = await folderHistorySource(candidate)
  if (!source || 'issue' in source) {
    return source ?? {}
  }
  const history = await readForeignBrowserHistory(source.path, candidate.format)
  if (history.status !== 'ok') {
    return { issue: history.status === 'locked' ? 'locked' : 'unreadable' }
  }
  const current = await folderHistorySource(candidate)
  if (
    !current ||
    !('path' in current) ||
    current.dev !== source.dev ||
    current.ino !== source.ino
  ) {
    return { issue: 'unreadable' }
  }
  return { history }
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

export async function previewImportFolder(
  owner: Electron.WebContents,
  id: string
): Promise<BrowserImportFolderPreview> {
  const selection = selections.get(owner)
  const candidate = selection?.candidates.get(id)
  if (!selection || !candidate) {
    return expired
  }
  const cached = selection.prepared.get(id)
  if (cached && !cached.preview.issue) {
    selection.prepared.delete(id)
    selection.prepared.set(id, cached)
    return cached.preview
  }
  const pending = selection.pending.get(id)
  if (pending) {
    return pending
  }
  const task = prepareFolderProfile(owner, selection, candidate, id)
  selection.pending.set(id, task)
  try {
    return await task
  } finally {
    selection.pending.delete(id)
  }
}

async function prepareFolderProfile(
  owner: Electron.WebContents,
  selection: FolderSelection,
  candidate: FolderCandidate,
  id: string
): Promise<BrowserImportFolderPreview> {
  selection.prepared.delete(id)
  try {
    if (!(await isCurrentFolderProfile(candidate))) {
      return expired
    }
    const [{ history, issue: historyIssue }, { extensions, issue: extensionIssue }] =
      await Promise.all([
        prepareHistory(candidate).catch(() => ({
          history: undefined,
          issue: 'unreadable' as const
        })),
        prepareExtensions(candidate).catch(() => ({ extensions: [], issue: 'unreadable' as const }))
      ])
    if (!(await isCurrentFolderProfile(candidate)) || selections.get(owner) !== selection) {
      return expired
    }
    // Keep only recent snapshots. Counts for other rows need no retained history.
    if (selection.prepared.size >= 3) {
      const oldest = selection.prepared.keys().next().value
      if (oldest) {
        selection.prepared.delete(oldest)
      }
    }
    const historyCount = history?.entries.length ?? 0
    const extensionCount = extensions.length
    const issue =
      historyIssue ?? extensionIssue ?? (!historyCount && !extensionCount ? 'empty' : undefined)
    const preview: BrowserImportFolderPreview = {
      historyCount,
      extensions: extensions.map(({ id, name }) => ({ id, name })),
      issue
    }
    selection.prepared.set(id, { preview, name: candidate.name, history, extensions })
    return preview
  } catch {
    return { historyCount: 0, extensions: [], issue: 'unreadable' }
  }
}

export function preparedImportFolder(
  owner: Electron.WebContents,
  destination: string,
  id: string | undefined
): PreparedProfile | null {
  const selection = selections.get(owner)
  return id && selection?.destination === destination ? (selection.prepared.get(id) ?? null) : null
}
