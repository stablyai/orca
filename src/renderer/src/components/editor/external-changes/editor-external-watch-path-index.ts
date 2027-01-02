import { joinPath } from '@/lib/path'
import { getExternalFileChangeRelativePath } from '@/lib/files/explorer/file-explorer-watch-path'
import { followsWorkingFileMove } from '@/lib/editor/file-operations/remap-open-editor-tabs-for-path-change'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { FsChangedPayload } from '#shared/file-watch/filesystem-change-event'
import { externalChangePathKeyFor } from '@/store/slices/editor/buffers/editor-buffer-identity'
import {
  isCaseInsensitiveRuntimeRoot,
  normalizeRuntimePathForComparison
} from '#shared/file-access/cross-platform-path'
import type { LocalWindowsWslPathIdentity } from '#shared/file-access/wsl-path-aliases'
import {
  IndexedPathLookup,
  pathBelowFolderIn,
  pathIdentity,
  type IndexedPath
} from './editor-external-watch-path-lookup'

// NFC can only fold a spelling that has a non-ASCII code unit, so ASCII paths skip the cross-spelling index.
const NON_ASCII = /[\u0080-\uffff]/

type WatchScope = {
  worktreeId: string
  worktreePath: string
  runtimeEnvironmentId: string | null
  allowLocalWindowsWslAliases?: true
  /** A single-file watch: only edit and preview tabs on that path match, never diffs keyed by a relative path. */
  documentPath?: string
  /** Whether the host opens one file under any letter case; asked only when a diff matches in another case. */
  ignoresLetterCase?: () => boolean
}

type IndexedOpenFile = {
  file: OpenFile
  index: number
  identity: LocalWindowsWslPathIdentity | null
}

type IndexedExternalWatchChange = IndexedPath & {
  relativePath: string
}

type DeletedOpenEditor = { file: OpenFile; normalizedDeletePath: string }

export type EditorExternalWatchBatchPathIndex = {
  createOrUpdatePaths: ReadonlyMap<string, string>
  hasFolderCreates: boolean
  changes: readonly IndexedExternalWatchChange[]
  deletedOpenEditors: readonly DeletedOpenEditor[]
  /** Tabs whose own path was deleted while this batch created it in another letter case. */
  caseOnlyRenamedEditors: readonly OpenFile[]
  /** Tabs whose own path had no delete but an ancestor folder's did. */
  openEditorsBelowDeletedFolders: readonly DeletedOpenEditor[]
  hasCombinedDiffConsumer: boolean
  matchesCreateOrUpdate: (file: OpenFile) => boolean
  isBelowCreatedFolder: (file: OpenFile) => boolean
  matchingOpenFiles: (
    change: IndexedExternalWatchChange,
    currentOpenFiles?: OpenFile[]
  ) => OpenFile[]
}

function openFileRuntimeOwner(file: Pick<OpenFile, 'runtimeEnvironmentId'>): string | null {
  return file.runtimeEnvironmentId?.trim() || null
}

function addToListMap<T>(map: Map<string, T[]>, key: string, value: T): void {
  const existing = map.get(key)
  if (existing) {
    existing.push(value)
  } else {
    map.set(key, [value])
  }
}

function collectMatchingFiles(
  direct: readonly IndexedOpenFile[],
  aliases: readonly IndexedOpenFile[],
  diffs: readonly IndexedOpenFile[],
  otherSpellings: readonly IndexedOpenFile[]
): OpenFile[] {
  // Direct matches already occur once per open-file index, in order.
  if (aliases.length === 0 && diffs.length === 0 && otherSpellings.length === 0) {
    return direct.map((entry) => entry.file)
  }
  const byIndex = new Map<number, OpenFile>()
  for (const entry of [...direct, ...aliases, ...diffs, ...otherSpellings]) {
    byIndex.set(entry.index, entry.file)
  }
  return [...byIndex.entries()].sort(([left], [right]) => left - right).map(([, file]) => file)
}

class IndexedOpenFileLookup {
  private readonly directEditors = new Map<string, IndexedOpenFile[]>()
  private readonly aliasEditors = new Map<string, IndexedOpenFile[]>()
  private readonly wslAliasEditors = new Map<string, IndexedOpenFile[]>()
  private readonly diffsByLowerCasePath = new Map<string, IndexedOpenFile[]>()
  // Why: macOS watchers report stored (often NFD) names while Git opens them NFC. Only clean tabs and
  // diffs join, so a distinct file on a byte-exact filesystem never marks unsaved edits changed on disk.
  private readonly reloadableByComposedPath = new Map<string, IndexedOpenFile[]>()
  readonly indexedOpenFiles = new Map<string, IndexedOpenFile>()
  readonly hasCombinedDiffConsumer: boolean

  readonly directKey: (filePath: string) => string

  constructor(
    openFiles: OpenFile[],
    private readonly scope: WatchScope,
    private readonly allowAliases: boolean
  ) {
    this.directKey = externalChangePathKeyFor(scope.worktreePath)
    const documentKey =
      scope.documentPath !== undefined ? this.directKey(scope.documentPath) : undefined
    // NTFS keeps NFC and NFD names as two files, and normalizedPath folds Windows path case.
    const matchesOtherSpellings = !isCaseInsensitiveRuntimeRoot(scope.worktreePath)
    let hasCombinedDiffConsumer = false
    for (const [index, file] of openFiles.entries()) {
      if (
        file.worktreeId !== scope.worktreeId ||
        openFileRuntimeOwner(file) !== scope.runtimeEnvironmentId
      ) {
        continue
      }
      if (file.mode === 'diff' && scope.documentPath !== undefined) {
        continue
      }
      if (
        file.mode === 'diff' &&
        (file.diffSource === 'combined-uncommitted' || file.diffSource === 'combined-all')
      ) {
        hasCombinedDiffConsumer = true
        continue
      }
      if (file.mode === 'diff') {
        if (file.diffSource === 'unstaged' || file.diffSource === 'staged') {
          const indexedDiff: IndexedOpenFile = { file, index, identity: null }
          if (followsWorkingFileMove(file)) {
            const identity = pathIdentity(file.filePath, allowAliases)
            this.indexedOpenFiles.set(file.id, { file, index, identity })
          }
          addToListMap(this.diffsByLowerCasePath, file.relativePath.toLowerCase(), indexedDiff)
          if (matchesOtherSpellings && !file.isDirty && NON_ASCII.test(file.relativePath)) {
            addToListMap(
              this.reloadableByComposedPath,
              normalizeRuntimePathForComparison(joinPath(scope.worktreePath, file.relativePath)),
              indexedDiff
            )
          }
        }
        continue
      }
      if (file.mode !== 'edit' && file.mode !== 'markdown-preview') {
        continue
      }
      if (documentKey !== undefined && this.directKey(file.filePath) !== documentKey) {
        continue
      }
      const identity = pathIdentity(file.filePath, allowAliases)
      const indexedFile = { file, index, identity }
      this.indexedOpenFiles.set(file.id, indexedFile)
      addToListMap(this.directEditors, this.directKey(file.filePath), indexedFile)
      if (matchesOtherSpellings && !file.isDirty && NON_ASCII.test(file.filePath)) {
        addToListMap(this.reloadableByComposedPath, identity.normalizedPath, indexedFile)
      }
      if (allowAliases) {
        addToListMap(this.aliasEditors, identity.aliasComparisonPath, indexedFile)
        if (identity.isWslUnc) {
          addToListMap(this.wslAliasEditors, identity.aliasComparisonPath, indexedFile)
        }
      }
    }
    this.hasCombinedDiffConsumer = hasCombinedDiffConsumer
  }

  matchingOpenFiles(change: IndexedExternalWatchChange): OpenFile[] {
    const aliases = !this.allowAliases
      ? []
      : change.identity.isWslUnc
        ? (this.aliasEditors.get(change.identity.aliasComparisonPath) ?? [])
        : (this.wslAliasEditors.get(change.identity.aliasComparisonPath) ?? [])
    return collectMatchingFiles(
      this.directEditors.get(this.directKey(change.absolutePath)) ?? [],
      aliases,
      this.matchingDiffs(change.relativePath),
      this.reloadableByComposedPath.get(change.identity.normalizedPath) ?? []
    )
  }

  // Why: a diff keeps Git's letter case while watchers report the disk's; as above, only clean ones join.
  private matchingDiffs(relativePath: string): IndexedOpenFile[] {
    if (this.diffsByLowerCasePath.size === 0) {
      return []
    }
    const diffs = this.diffsByLowerCasePath.get(relativePath.toLowerCase())
    if (!diffs) {
      return []
    }
    return diffs.filter(
      ({ file }) =>
        file.relativePath === relativePath ||
        (!file.isDirty && this.scope.ignoresLetterCase?.() === true)
    )
  }
}

export function indexEditorExternalWatchBatchPaths(
  payload: FsChangedPayload,
  openFiles: OpenFile[],
  scope: WatchScope
): EditorExternalWatchBatchPathIndex {
  const allowAliases = scope.allowLocalWindowsWslAliases === true
  const createOrUpdateLookup = new IndexedPathLookup<IndexedPath>(allowAliases)
  const deleteLookup = new IndexedPathLookup<IndexedPath>(allowAliases)
  const folderCreateLookup = new IndexedPathLookup<IndexedPath>(allowAliases)
  const createOrUpdatePaths = new Map<string, string>()
  let hasDeletes = false
  let hasFolderCreates = false
  const changesByRelativePath = new Map<string, IndexedExternalWatchChange>()

  for (const event of payload.events) {
    if (event.kind === 'overflow') {
      continue
    }
    const eventPath: IndexedPath = {
      absolutePath: event.absolutePath,
      identity: pathIdentity(event.absolutePath, allowAliases)
    }
    if (event.kind === 'delete') {
      deleteLookup.add(eventPath, eventPath)
      hasDeletes = true
      continue
    }
    if (event.isDirectory !== true) {
      createOrUpdatePaths.set(eventPath.identity.normalizedPath, event.absolutePath)
      createOrUpdateLookup.add(eventPath, eventPath)
    }
    // Why: a create whose stat failed carries no isDirectory and may be a folder moved back.
    if (event.kind === 'create' && event.isDirectory !== false) {
      folderCreateLookup.add(eventPath, eventPath)
      hasFolderCreates = true
    }
    const relativePath = getExternalFileChangeRelativePath(
      scope.worktreePath,
      event.absolutePath,
      event.isDirectory
    )
    if (relativePath && !changesByRelativePath.has(relativePath)) {
      const absolutePath = joinPath(scope.worktreePath, relativePath)
      changesByRelativePath.set(relativePath, {
        relativePath,
        absolutePath,
        identity: eventPath.identity
      })
    }
  }

  const initialOpenFileLookup = new IndexedOpenFileLookup(openFiles, scope, allowAliases)
  const openFileLookups = new WeakMap<OpenFile[], IndexedOpenFileLookup>()
  openFileLookups.set(openFiles, initialOpenFileLookup)
  const getOpenFileLookup = (currentOpenFiles: OpenFile[]): IndexedOpenFileLookup => {
    const existing = openFileLookups.get(currentOpenFiles)
    if (existing) {
      return existing
    }
    const indexed = new IndexedOpenFileLookup(currentOpenFiles, scope, allowAliases)
    openFileLookups.set(currentOpenFiles, indexed)
    return indexed
  }
  const documentKey =
    scope.documentPath !== undefined
      ? initialOpenFileLookup.directKey(scope.documentPath)
      : undefined
  const identityOf = (file: OpenFile): LocalWindowsWslPathIdentity =>
    initialOpenFileLookup.indexedOpenFiles.get(file.id)?.identity ??
    pathIdentity(file.filePath, allowAliases)
  const matchesCreateOrUpdate = (file: OpenFile): boolean =>
    (documentKey === undefined || initialOpenFileLookup.directKey(file.filePath) === documentKey) &&
    createOrUpdateLookup.get(identityOf(file)) !== undefined
  const rootPrefix = `${pathIdentity(scope.worktreePath, allowAliases).normalizedPath}/`
  const isBelowCreatedFolder = (file: OpenFile): boolean =>
    pathBelowFolderIn(folderCreateLookup, identityOf(file), rootPrefix) !== undefined
  const deletedOpenEditors: DeletedOpenEditor[] = []
  const openEditorsBelowDeletedFolders: DeletedOpenEditor[] = []
  const caseOnlyRenamedEditors: OpenFile[] = []
  const { directKey } = initialOpenFileLookup
  let createsByLowerCasePath: Map<string, string> | undefined
  if (hasDeletes) {
    for (const { file, identity } of initialOpenFileLookup.indexedOpenFiles.values()) {
      const deletedPath = deleteLookup.get(identity!)
      if (deletedPath && createOrUpdatePaths.size > 0) {
        createsByLowerCasePath ??= new Map(
          Array.from(createOrUpdatePaths, ([path, created]) => [path.toLowerCase(), created])
        )
        const createdPath = createsByLowerCasePath.get(
          deletedPath.identity.normalizedPath.toLowerCase()
        )
        if (createdPath !== undefined) {
          // Why: direct keys keep NFC/NFD apart; only the disk knows whether the volume folds case.
          const createdKey = directKey(createdPath)
          const tabKey = directKey(file.filePath)
          if (createdKey !== tabKey && createdKey.toLowerCase() === tabKey.toLowerCase()) {
            caseOnlyRenamedEditors.push(file)
            continue
          }
        }
      }
      if (deletedPath) {
        deletedOpenEditors.push({ file, normalizedDeletePath: deletedPath.identity.normalizedPath })
        continue
      }
      const normalizedDeletePath = pathBelowFolderIn(deleteLookup, identity!, rootPrefix)
      if (normalizedDeletePath) {
        openEditorsBelowDeletedFolders.push({ file, normalizedDeletePath })
      }
    }
  }

  return {
    createOrUpdatePaths,
    hasFolderCreates,
    changes: [...changesByRelativePath.values()],
    deletedOpenEditors,
    caseOnlyRenamedEditors,
    openEditorsBelowDeletedFolders,
    hasCombinedDiffConsumer: initialOpenFileLookup.hasCombinedDiffConsumer,
    matchesCreateOrUpdate,
    isBelowCreatedFolder,
    matchingOpenFiles: (change, currentOpenFiles = openFiles) =>
      getOpenFileLookup(currentOpenFiles).matchingOpenFiles(change)
  }
}
