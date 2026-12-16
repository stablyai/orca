import type { editor } from 'monaco-editor'

type DiffViewerModelPathInput = {
  modelKey: string
  modelOwnerKey?: string
  originalModelKey?: string
  modifiedModelKey?: string
  generationSuffix: string
}

type DiffViewerModelPathPrefixes = {
  originalModelPathPrefix: string
  modifiedModelPathPrefix: string
}

export type DisposableMonacoModel = Pick<editor.ITextModel, 'dispose' | 'isAttachedToEditor'> & {
  uri: { toString(skipEncoding?: boolean): string }
}

export type MonacoModelRegistry<TModel extends DisposableMonacoModel = DisposableMonacoModel> = {
  Uri: {
    parse(value: string): unknown
  }
  editor: {
    getModel(uri: unknown): TModel | null
    getModels(): TModel[]
  }
}

export function getDiffViewerModelKey(fileId: string, tabId: string): string {
  return tabId === fileId ? fileId : `${fileId}::${tabId}`
}

function encodeDiffViewerModelKey(modelKey: string): string {
  return encodeURIComponent(modelKey).replace(/~/g, '~7E').replace(/%/g, '~')
}

export function getDiffViewerMonacoModelPathPrefixes(
  modelKey: string
): DiffViewerModelPathPrefixes {
  const encodedOwnerKey = encodeDiffViewerModelKey(modelKey)
  return {
    originalModelPathPrefix: `diff:original:${encodedOwnerKey}`,
    modifiedModelPathPrefix: `diff:modified:${encodedOwnerKey}`
  }
}

type DiffViewerModelPaths = { originalModelPath: string; modifiedModelPath: string }

// Views unmount while keeping their models, so a remount must know which pair it supersedes.
const lastDiffViewerModelPathsByOwner = new Map<string, Map<string, DiffViewerModelPaths>>()
// Persist large-diff generation across park/remount until actual tab close so saved undo is never disposed as superseded.
const largeDiffGenerationByOwner = new Map<string, Map<string, number>>()

export function recallDiffViewerLargeDiffGeneration(ownerKey: string, modelKey: string): number {
  return largeDiffGenerationByOwner.get(ownerKey)?.get(modelKey) ?? 0
}

export function advanceDiffViewerLargeDiffGeneration(ownerKey: string, modelKey: string): number {
  let byModelKey = largeDiffGenerationByOwner.get(ownerKey)
  if (!byModelKey) {
    byModelKey = new Map()
    largeDiffGenerationByOwner.set(ownerKey, byModelKey)
  }
  const next = (byModelKey.get(modelKey) ?? 0) + 1
  byModelKey.set(modelKey, next)
  return next
}

export function recallDiffViewerModelPaths(
  ownerKey: string,
  modelKey: string
): DiffViewerModelPaths | undefined {
  return lastDiffViewerModelPathsByOwner.get(ownerKey)?.get(modelKey)
}

export function rememberDiffViewerModelPaths(
  ownerKey: string,
  modelKey: string,
  paths: DiffViewerModelPaths
): void {
  let byModelKey = lastDiffViewerModelPathsByOwner.get(ownerKey)
  if (!byModelKey) {
    byModelKey = new Map()
    lastDiffViewerModelPathsByOwner.set(ownerKey, byModelKey)
  }
  byModelKey.set(modelKey, paths)
}

export function hasDiffViewerModelPaths(ownerKey: string): boolean {
  return lastDiffViewerModelPathsByOwner.has(ownerKey)
}

export function forgetDiffViewerTab(ownerKey: string, tabId: string): void {
  const modelKey = getDiffViewerModelKey(ownerKey, tabId)
  // An empty path map still tells the file's park and close sweeps to include Changes models.
  lastDiffViewerModelPathsByOwner.get(ownerKey)?.delete(modelKey)
  const generations = largeDiffGenerationByOwner.get(ownerKey)
  if (generations?.delete(modelKey) && generations.size === 0) {
    largeDiffGenerationByOwner.delete(ownerKey)
  }
}

export function forgetDiffViewerModelPaths(ownerKey: string): void {
  lastDiffViewerModelPathsByOwner.delete(ownerKey)
  largeDiffGenerationByOwner.delete(ownerKey)
}

export function getDiffViewerMonacoModelPaths({
  modelKey,
  modelOwnerKey = modelKey,
  originalModelKey,
  modifiedModelKey,
  generationSuffix
}: DiffViewerModelPathInput): DiffViewerModelPaths {
  const prefixes = getDiffViewerMonacoModelPathPrefixes(modelOwnerKey)
  const resolvedOriginalModelKey = encodeDiffViewerModelKey(originalModelKey ?? modelKey)
  const resolvedModifiedModelKey = encodeDiffViewerModelKey(modifiedModelKey ?? modelKey)

  return {
    originalModelPath: `${prefixes.originalModelPathPrefix}:${resolvedOriginalModelKey}${generationSuffix}`,
    modifiedModelPath: `${prefixes.modifiedModelPathPrefix}:${resolvedModifiedModelKey}${generationSuffix}`
  }
}

export function disposeUnattachedDiffViewerMonacoModels(
  monacoRegistry: MonacoModelRegistry,
  modelPaths: { originalModelPath: string; modifiedModelPath: string }
): void {
  disposeUnattachedMonacoModelPaths(monacoRegistry, [
    modelPaths.originalModelPath,
    modelPaths.modifiedModelPath
  ])
}

export function disposeUnattachedMonacoModelPaths(
  monacoRegistry: MonacoModelRegistry,
  modelPaths: readonly string[]
): void {
  for (const modelPath of modelPaths) {
    const model = monacoRegistry.editor.getModel(monacoRegistry.Uri.parse(modelPath))
    disposeUnattachedMonacoModel(model)
  }
}

/** Sweep owned prefixes in one registry pass; per-prefix scans multiply retained-model enumeration and URI allocations. */
export function disposeUnattachedMonacoModelsByPathPrefixes<
  TModel extends DisposableMonacoModel = DisposableMonacoModel
>(
  monacoRegistry: MonacoModelRegistry<TModel>,
  modelPathPrefixes: readonly string[],
  onAttachedModel?: (model: TModel, prefix: string) => void,
  isStillOwned: (prefix: string) => boolean = () => true,
  shouldDispose?: (model: TModel, prefix: string) => boolean
): void {
  if (modelPathPrefixes.length === 0) {
    return
  }

  const matchPrefix = createModelPathPrefixMatcher(modelPathPrefixes)
  for (const model of monacoRegistry.editor.getModels()) {
    const prefix = matchPrefix(model.uri)
    if (prefix !== undefined && isStillOwned(prefix)) {
      if (model.isAttachedToEditor()) {
        onAttachedModel?.(model, prefix)
      } else if (!shouldDispose || shouldDispose(model, prefix)) {
        model.dispose()
      }
    }
  }
}

export function createModelPathPrefixMatcher(
  modelPathPrefixes: Iterable<string>
): (uri: DisposableMonacoModel['uri']) => string | undefined {
  const ownedPrefixes = new Set(modelPathPrefixes)
  let shortestPrefixLength = Number.POSITIVE_INFINITY
  let longestPrefixLength = 0
  for (const prefix of ownedPrefixes) {
    shortestPrefixLength = Math.min(shortestPrefixLength, prefix.length)
    longestPrefixLength = Math.max(longestPrefixLength, prefix.length)
  }

  const bounds = { shortestPrefixLength, longestPrefixLength }
  // Uri.parse can expose decoded or encoded tab IDs. Both forms include the diff: scheme.
  return (uri) =>
    findOwnedPathPrefix(uri.toString(true), ownedPrefixes, bounds) ??
    findOwnedPathPrefix(uri.toString(), ownedPrefixes, bounds)
}

/** Probe URI colon boundaries for exact/prefix ownership, making work depend on segments rather than owned-prefix count. */
function findOwnedPathPrefix(
  uriString: string,
  ownedPrefixes: ReadonlySet<string>,
  bounds: { shortestPrefixLength: number; longestPrefixLength: number }
): string | undefined {
  if (ownedPrefixes.has(uriString)) {
    return uriString
  }

  for (
    let boundary = uriString.indexOf(':');
    boundary !== -1 && boundary <= bounds.longestPrefixLength;
    boundary = uriString.indexOf(':', boundary + 1)
  ) {
    if (
      boundary >= bounds.shortestPrefixLength &&
      ownedPrefixes.has(uriString.slice(0, boundary))
    ) {
      return uriString.slice(0, boundary)
    }
  }

  return undefined
}

function disposeUnattachedMonacoModel(model: DisposableMonacoModel | null): void {
  if (!model || model.isAttachedToEditor()) {
    return
  }

  model.dispose()
}
