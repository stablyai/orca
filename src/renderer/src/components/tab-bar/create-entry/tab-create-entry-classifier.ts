import type { TaskFolderMemberCheckout } from '#shared/project/task-folder/task-folder-types'
import {
  getPreparedQuickOpenFiles,
  isQuickOpenQueryTooLarge,
  lowerQuickOpenText,
  type QuickOpenIndexedFile
} from '#shared/quick-open/quick-open-path-search'
import {
  parseQuickOpenQueryTarget,
  preferListedQuickOpenTarget,
  type QuickOpenQueryTarget
} from '#shared/quick-open/quick-open-query-target'
import type { RuntimeFileListState } from '../../file-actions/quick-open/quick-open-file-list'
import { translate } from '@/i18n/i18n'
import { basename } from '@/lib/path'
import type { Translate } from '@/i18n/use-translate'
import { getTabEntryOmniboxPlaceholder } from './tab-create-entry-copy'
import {
  DEFAULT_SEARCH_ENGINE,
  SCOPED_CODE_NAME,
  type SearchEngine
} from '#shared/browser/navigation/browser-url'
import { withoutPastedUrlWrapping } from '#shared/browser/navigation/pasted-url-wrapping'
import { detectLanguage } from '#shared/editor-language/editor-language-detect'
import { errorMessage } from '#shared/errors/error-message'
import {
  findExistingFileMatches,
  isFileNamedBy,
  isLikelyNewFileIntent,
  type ExistingFileMatch
} from './tab-create-entry-file-matches'
import { parseForcedSearchQuery } from './tab-create-entry-forced-search'
import {
  isTabEntryAbsolutePathLike,
  type TabEntryLocalPlatform,
  validateNewTabEntryAbsolutePath,
  validateNewTabEntryRelativePath
} from './tab-create-entry-path-validation'
import {
  classifyExplicitUrl,
  classifyHostUrl,
  getHostClassificationReadiness,
  isLocalDomainFilePathCandidate
} from './tab-create-entry-url-classification'

export type TabEntryOptionsContext = {
  taskMembers?: readonly TaskFolderMemberCheckout[]
  allowAbsolutePaths?: boolean
  hasWorkspace?: boolean
  localPlatform?: TabEntryLocalPlatform
  searchEngine?: SearchEngine
}

export function getTabEntryAbsolutePathRemoteBlockedMessage(t: Translate = translate): string {
  return t(
    'auto.components.tab.bar.tab.create.entry.classifier.absolutePathRemoteBlocked',
    'Absolute paths require a local workspace.'
  )
}

type TabEntryClassification =
  | { kind: 'empty'; message: string }
  | { kind: 'explicit-url'; url: string }
  | ExistingFileMatch
  | { kind: 'host-url'; url: string }
  | { kind: 'search'; engine: SearchEngine; query: string }
  | { kind: 'new-file'; relativePath: string; outsideGit?: boolean }
  | { kind: 'absolute-file'; filePath: string; location?: QuickOpenQueryTarget }
  | { kind: 'file-url'; filePath: string; hash?: string }
  | { kind: 'blocked'; message: string }

export type TabEntryActionClassification = Exclude<
  TabEntryClassification,
  { kind: 'blocked' | 'empty' }
>

export type TabEntryOption = {
  classification: TabEntryClassification
  id: string
}

function tabEntryActionOptionId(classification: TabEntryActionClassification): string {
  switch (classification.kind) {
    case 'existing-file':
    case 'new-file':
      return `${classification.kind}:${classification.relativePath}`
    case 'absolute-file':
      return `${classification.kind}:${classification.filePath}`
    case 'file-url':
      return `${classification.kind}:${classification.filePath}${classification.hash ?? ''}`
    case 'explicit-url':
    case 'host-url':
      return `${classification.kind}:${classification.url}`
    case 'search':
      return `search:${classification.query}`
  }
}

function emptyOption(t?: Translate): TabEntryOption {
  return {
    id: 'empty',
    // Share placeholder guidance so the empty row and input describe the same search.
    classification: { kind: 'empty', message: getTabEntryOmniboxPlaceholder(t) }
  }
}

function blockedOption(id: string, message: string): TabEntryOption {
  return { id, classification: { kind: 'blocked', message } }
}

function invalidPathOption(error: unknown): TabEntryOption {
  return blockedOption('invalid-path', errorMessage(error))
}

function fileListStatusOption(
  fileList: RuntimeFileListState,
  t: Translate = translate
): TabEntryOption | null {
  if (fileList.loading) {
    return blockedOption(
      'loading',
      t('auto.components.tab.bar.tab.create.entry.classifier.097a982ee0', 'Loading files...')
    )
  }
  return fileList.loadError ? blockedOption('load-error', fileList.loadError) : null
}

function clampActionLimit(limit: number): number {
  return Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 0
}

function toOptions(
  classifications: TabEntryActionClassification[],
  limit: number,
  status?: TabEntryOption | null
): TabEntryOption[] {
  const options: TabEntryOption[] = classifications
    .slice(0, clampActionLimit(limit))
    .map((classification) => ({
      id: tabEntryActionOptionId(classification),
      classification
    }))
  if (status) {
    options.push(status)
  }
  return options
}

function isExactFileMatch({ matchKind }: ExistingFileMatch): boolean {
  return matchKind === 'exact-path' || matchKind === 'exact-basename'
}

function locationOf(target: QuickOpenQueryTarget): { location?: QuickOpenQueryTarget } {
  return target.line === undefined ? {} : { location: target }
}

function findQuotedFiles(
  pathQuery: string,
  files: readonly QuickOpenIndexedFile[],
  limit: number
): ExistingFileMatch[] {
  const path = lowerQuickOpenText(pathQuery.trim().replaceAll('\\', '/')).replace(/^\.\//, '')
  const filename = basename(path)
  const direct: ExistingFileMatch[] = []
  const nested: ExistingFileMatch[] = []
  for (const { path: relativePath, lowerPath, lowerFilename } of files) {
    const matches = lowerPath === path ? direct : nested
    if (lowerFilename !== filename || matches.length >= limit) {
      continue
    }
    const file: ExistingFileMatch = {
      kind: 'existing-file',
      matchKind: path === filename && path !== lowerPath ? 'exact-basename' : 'exact-path',
      relativePath
    }
    if (isFileNamedBy(pathQuery, file)) {
      matches.push(file)
    }
  }
  return [...direct, ...nested].slice(0, limit)
}

function findFilesAtTarget(
  query: string,
  files: string[],
  limit: number
): { target: QuickOpenQueryTarget; existingFiles: ExistingFileMatch[] } {
  const indexedFiles = getPreparedQuickOpenFiles(files)
  const filesAsTyped = findExistingFileMatches(query, indexedFiles, limit)
  // A literal filename takes precedence over surrounding quotes and line suffixes.
  const target = filesAsTyped.some(isExactFileMatch)
    ? { pathQuery: query }
    : preferListedQuickOpenTarget(query, parseQuickOpenQueryTarget(query), files)
  if (target.line !== undefined) {
    return {
      target,
      existingFiles: findExistingFileMatches(target.pathQuery, indexedFiles, limit).map((file) => ({
        ...file,
        location: target
      }))
    }
  }
  if (target.pathQuery !== query) {
    const namedFiles = findQuotedFiles(target.pathQuery, indexedFiles, limit)
    if (namedFiles.length > 0) {
      return { target, existingFiles: namedFiles }
    }
  }
  return { target, existingFiles: filesAsTyped }
}

/** The files at a line of a listed file, as in `Makefile:30`; null for any other text. */
function findListedFileLine(
  query: string,
  fileList: RuntimeFileListState,
  limit: number
): ReturnType<typeof findFilesAtTarget> | null {
  if (fileList.loading || fileList.loadError) {
    return null
  }
  // Why: this runs on each keystroke, so text that holds no line never scans the file list.
  if (parseQuickOpenQueryTarget(query).line === undefined) {
    return null
  }
  const found = findFilesAtTarget(query, fileList.files, limit)
  const namesListedFile =
    found.target.line !== undefined &&
    found.existingFiles.some((file) => isFileNamedBy(found.target.pathQuery, file))
  return namesListedFile ? found : null
}

function absolutePathOptions(
  query: string,
  context: TabEntryOptionsContext,
  limit: number,
  t: Translate
): TabEntryOption[] {
  if (!context.allowAbsolutePaths) {
    return [blockedOption('absolute-path-blocked', getTabEntryAbsolutePathRemoteBlockedMessage(t))]
  }
  try {
    const target = parseQuickOpenQueryTarget(query)
    const filePath = validateNewTabEntryAbsolutePath(target.pathQuery, context.localPlatform, t)
    return toOptions([{ kind: 'absolute-file', filePath, ...locationOf(target) }], limit)
  } catch (error) {
    return [blockedOption('invalid-absolute-path', errorMessage(error))]
  }
}

/** Files that the text names come first; a search slot stays even when they fill the list. */
function namedFilesBeforeSearch(
  files: readonly ExistingFileMatch[],
  isNamed: (file: ExistingFileMatch) => boolean,
  search: TabEntryActionClassification,
  limit: number
): TabEntryActionClassification[] {
  const namedFiles = files.filter(isNamed)
  const otherFiles = files.filter((file) => !namedFiles.includes(file))
  return [...namedFiles.slice(0, Math.max(limit - 1, 1)), search, ...otherFiles]
}

// Why: `std::vector` looks like a URL, `Foo::bar.baz` like a new file and `T::new` like a Windows drive.
function scopedNameOptions(
  query: string,
  search: TabEntryActionClassification,
  fileList: RuntimeFileListState,
  limit: number,
  t: Translate
): TabEntryOption[] {
  const status = fileListStatusOption(fileList, t)
  const { target, existingFiles } = findFilesAtTarget(query, status ? [] : fileList.files, limit)
  const scopedName = lowerQuickOpenText(query)
  // `std::max(1,2)` may be a call, so only a file that the text really names comes before the search.
  const isNamed = (file: ExistingFileMatch) =>
    isFileNamedBy(target.pathQuery, file) ||
    lowerQuickOpenText(basename(file.relativePath)).includes(scopedName)
  return toOptions(namedFilesBeforeSearch(existingFiles, isNamed, search, limit), limit, status)
}

function readNewFile(
  query: string,
  context: TabEntryOptionsContext,
  t: Translate
): { newFile: TabEntryActionClassification | null; pathError: unknown } {
  try {
    const relativePath = validateNewTabEntryRelativePath(query, t)
    const outsideGit =
      context.taskMembers &&
      !context.taskMembers.some(
        (member) =>
          member.kind === 'git' &&
          relativePath.startsWith(`${member.relativePath.replaceAll('\\', '/')}/`)
      )
    const newFile: TabEntryActionClassification = {
      kind: 'new-file',
      relativePath,
      ...(outsideGit ? { outsideGit: true } : {})
    }
    return { newFile, pathError: null }
  } catch (error) {
    return { newFile: null, pathError: error }
  }
}

/** The order of search, listed files and "create file" for text that is neither a URL nor a listed file. */
function orderByIntent(
  query: string,
  search: TabEntryActionClassification,
  files: readonly ExistingFileMatch[],
  createFile: readonly TabEntryActionClassification[],
  limit: number
): TabEntryActionClassification[] {
  if (isLikelyNewFileIntent(query)) {
    return [...createFile, search, ...files]
  }
  // Treat extensionless phrases as search so accidental creation cannot leave an empty file that permanently outranks it.
  if (/\s/.test(query)) {
    return [search, ...files]
  }
  // Short Latin tokens match too many filenames to imply file intent; CJK words can be short.
  if (/^[\p{Script=Latin}\p{Nd}]{1,2}$/u.test(query.normalize('NFC'))) {
    return [search, ...files, ...createFile]
  }
  const literalFiles = files.filter((file) => file.matchKind === 'literal-basename')
  const fuzzyFiles = files.filter((file) => file.matchKind === 'fuzzy')
  // Reserve a search slot even when literal filename matches fill the list.
  return [...literalFiles.slice(0, Math.max(limit - 1, 1)), search, ...fuzzyFiles, ...createFile]
}

export function classifyTabEntryQuery(
  query: string,
  fileList: RuntimeFileListState,
  context: TabEntryOptionsContext = {}
): TabEntryClassification {
  return (
    getTabEntryOptions(query, fileList, 1, context)[0]?.classification ??
    emptyOption().classification
  )
}

export function getTabEntryOptions(
  query: string,
  fileList: RuntimeFileListState,
  limit = 4,
  context: TabEntryOptionsContext = {},
  t: Translate = translate
): TabEntryOption[] {
  if (isQuickOpenQueryTooLarge(query)) {
    return [
      blockedOption(
        'query-too-large',
        t(
          'auto.components.tab.bar.tab.create.entry.classifier.queryTooLarge',
          'Search text is too large.'
        )
      )
    ]
  }

  const parsedSearch = parseForcedSearchQuery(query)
  const trimmed = parsedSearch.query
  const engine = context.searchEngine ?? DEFAULT_SEARCH_ENGINE
  const search: TabEntryActionClassification = { kind: 'search', engine, query: trimmed }
  if (parsedSearch.forced) {
    return trimmed ? toOptions([search], limit) : [emptyOption(t)]
  }
  if (!trimmed) {
    return [emptyOption(t)]
  }

  if (isTabEntryAbsolutePathLike(trimmed)) {
    return absolutePathOptions(trimmed, context, limit, t)
  }
  if (SCOPED_CODE_NAME.test(trimmed)) {
    return scopedNameOptions(trimmed, search, fileList, limit, t)
  }

  const explicitUrl = classifyExplicitUrl(withoutPastedUrlWrapping(trimmed), t)
  // Why: a name such as `Makefile` or `main.c` reads as a URL scheme before a colon, which is
  // refused; `make` and compilers print exactly that for a file in their own folder.
  const listedFileLine =
    explicitUrl?.kind === 'blocked'
      ? findListedFileLine(trimmed, fileList, Math.max(clampActionLimit(limit), 1))
      : null
  if (explicitUrl && !listedFileLine) {
    return explicitUrl.kind === 'blocked'
      ? [blockedOption('invalid-url', explicitUrl.message)]
      : toOptions([explicitUrl], limit)
  }

  const domainReadiness = getHostClassificationReadiness(trimmed)
  const domainParserUnready = domainReadiness !== 'ready'
  const hostUrl = domainParserUnready ? null : classifyHostUrl(trimmed, undefined, t)
  const { newFile, pathError } = readNewFile(trimmed, context, t)

  const fileStatus = fileListStatusOption(fileList, t)
  if (fileStatus) {
    if (domainParserUnready) {
      return [fileStatus]
    }
    if (hostUrl?.kind === 'blocked') {
      return [fileStatus]
    }
    if (hostUrl?.kind === 'host-url') {
      return toOptions([hostUrl], limit, fileStatus)
    }
    // Wait for path-shaped scans before reporting errors that a completed listing may replace.
    if (isLikelyNewFileIntent(trimmed)) {
      return [fileStatus]
    }
    if (pathError) {
      return [invalidPathOption(pathError)]
    }
    return toOptions([search], limit, fileStatus)
  }

  const actionLimit = clampActionLimit(limit)
  const { target, existingFiles } =
    listedFileLine ?? findFilesAtTarget(trimmed, fileList.files, Math.max(actionLimit, 1))
  const namesLine = target.line !== undefined
  const exactExistingFiles = existingFiles.filter(isExactFileMatch)

  if (domainReadiness === 'failed') {
    const failure = blockedOption(
      'domain-lookup-failed',
      t(
        'auto.components.tab.bar.tab.create.entry.classifier.domainLookupFailed',
        'Could not verify domain. Enter an http:// or https:// URL.'
      )
    )
    const matches = toOptions(existingFiles, actionLimit)
    // Implicit submits use the first classification. Only an exact file may win over a failed lookup.
    return exactExistingFiles.length ? [...matches, failure] : [failure, ...matches]
  }

  // `main.rs:12` could be an address too; a source file wins, but a file named `localhost` does not.
  const mayBeAddress = domainParserUnready || hostUrl !== null
  const leadingFiles = namesLine
    ? exactExistingFiles.filter(
        ({ relativePath }) => mayBeAddress && detectLanguage(relativePath) !== 'plaintext'
      )
    : exactExistingFiles
  if (leadingFiles.length > 0) {
    const options: TabEntryActionClassification[] = [...leadingFiles]
    if (hostUrl?.kind === 'host-url') {
      options.push(hostUrl)
    } else if (!domainParserUnready && !hostUrl && newFile) {
      options.push(search)
    }
    options.push(...existingFiles.filter((file) => file.matchKind === 'literal-basename'))
    return toOptions(options, actionLimit)
  }
  // Never fall through to `new-file` for an ambiguous domain+path while ICANN suffix parsing is pending or failed.
  if (domainReadiness === 'loading') {
    return [
      blockedOption(
        'domain-loading',
        t(
          'auto.components.tab.bar.tab.create.entry.classifier.checkingDomain',
          'Checking domain...'
        )
      )
    ]
  }
  // `src/cart.ts:12` is a line of a file that exists, never the name of a new one.
  const createFile = context.hasWorkspace !== false && newFile && !namesLine ? [newFile] : []
  if (hostUrl?.kind === 'blocked') {
    return [blockedOption('invalid-url', hostUrl.message)]
  }
  if (hostUrl?.kind === 'host-url') {
    const localCreateFile = isLocalDomainFilePathCandidate(trimmed) ? createFile : []
    return toOptions([hostUrl, ...localCreateFile, ...existingFiles], actionLimit)
  }
  if (namesLine && existingFiles.length > 0) {
    // `max(1,2)` may be a call, so only a file that the text really names comes before the search.
    const isNamed = (file: ExistingFileMatch) => isFileNamedBy(target.pathQuery, file)
    return toOptions(
      namedFilesBeforeSearch(existingFiles, isNamed, search, actionLimit),
      actionLimit
    )
  }
  if (pathError || !newFile) {
    // Incomplete paths such as src/ still match files; preserve those rows through validation errors.
    return existingFiles.length > 0
      ? toOptions(existingFiles, actionLimit)
      : [invalidPathOption(pathError)]
  }
  return toOptions(
    orderByIntent(trimmed, search, existingFiles, createFile, actionLimit),
    actionLimit
  )
}
