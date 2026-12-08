import type * as Monaco from 'monaco-editor'
import {
  DefinitionAdapter,
  LibFiles
} from 'monaco-editor/esm/vs/language/typescript/languageFeatures.js'
import { useAppStore } from '@/store/index'
import { scheduleEditorLineReveal } from '@/store/slices/editor/focus/editor-focus-reveal'
import { getRuntimeTargetForFileOwner } from '@/lib/files/access/file-owner-runtime-target'
import { getRelativePathInsideRoot } from '@/lib/path'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import {
  findExport,
  findImportNavigationRequest,
  scanImportStatements,
  type ImportedName
} from '../import-navigation/import-source-scan'
import {
  resolveModuleSpecifier,
  type ImportNavigationFileAccess
} from '../import-navigation/module-specifier-resolution'
import {
  createOpenFileImportAccess,
  importSourceRoot,
  type ImportSourceFile
} from '../import-navigation/open-file-import-access'

type MonacoNamespace = typeof Monaco

type ImportTarget = {
  filePath: string
  relativePath: string
  worktreeId: string
  runtimeEnvironmentId: string | null
  externalSshTargetId?: string
}

type ResolvedExport = { filePath: string; content: string; offset: number }

// Monaco underlines and previews only definitions whose model exists, so targets get a read-only twin.
const IMPORT_TARGET_SCHEME = 'orca-import-target'
const MAX_TARGET_MODELS = 8
const MAX_EXPORT_HOPS = 6

const sourceEditors = new Map<Monaco.editor.ICodeEditor, () => string>()
const importTargets = new Map<string, ImportTarget>()

/** Lets Go to Definition in this editor follow imports through its tab's host. */
export function registerImportNavigationEditor(
  editorInstance: Monaco.editor.ICodeEditor,
  getFileId: () => string
): void {
  sourceEditors.set(editorInstance, getFileId)
  editorInstance.onDidDispose(() => {
    if (sourceEditors.get(editorInstance) === getFileId) {
      sourceEditors.delete(editorInstance)
    }
  })
}

function sourceFileOf(model: Monaco.editor.ITextModel): (ImportSourceFile & { id: string }) | null {
  for (const [editorInstance, getFileId] of sourceEditors) {
    if (editorInstance.getModel() !== model) {
      continue
    }
    const fileId = getFileId()
    const file = useAppStore.getState().openFiles.find((candidate) => candidate.id === fileId)
    if (file?.mode === 'edit') {
      return file
    }
  }
  return null
}

async function followExport(
  access: ImportNavigationFileAccess,
  filePath: string,
  imported: ImportedName,
  rootPath: string,
  hops: number
): Promise<ResolvedExport | null> {
  const content = await access.readText(filePath)
  if (content === null) {
    return null
  }
  const lookup = findExport(content, imported)
  if (!lookup || hops >= MAX_EXPORT_HOPS) {
    return { filePath, content, offset: lookup?.kind === 'declared' ? lookup.offset : 0 }
  }
  if (lookup.kind === 'declared') {
    return { filePath, content, offset: lookup.offset }
  }
  const forwards =
    lookup.kind === 'forwarded'
      ? [{ specifier: lookup.specifier, imported: lookup.imported }]
      : lookup.specifiers.map((specifier) => ({ specifier, imported }))
  for (const forward of forwards) {
    const next = await resolveModuleSpecifier(access, forward.specifier, {
      fromFilePath: filePath,
      rootPath
    })
    const found = next
      ? await followExport(access, next, forward.imported, rootPath, hops + 1)
      : null
    // A star re-export that does not declare the name is a miss, not a landing spot.
    if (found && (lookup.kind === 'forwarded' || found.offset > 0 || imported === '*')) {
      return found
    }
  }
  return { filePath, content, offset: 0 }
}

function targetModel(
  monaco: MonacoNamespace,
  target: ImportTarget,
  content: string
): Monaco.editor.ITextModel {
  const uri = monaco.Uri.from({
    scheme: IMPORT_TARGET_SCHEME,
    // The same path on two hosts must not share a model.
    authority: encodeURIComponent(
      `${target.worktreeId}|${target.runtimeEnvironmentId ?? ''}|${target.externalSshTargetId ?? ''}`
    ),
    path: monaco.Uri.file(target.filePath).path
  })
  const key = uri.toString()
  importTargets.delete(key)
  importTargets.set(key, target)
  // Plaintext keeps the twin out of the TypeScript worker's program.
  const model = monaco.editor.getModel(uri) ?? monaco.editor.createModel(content, 'plaintext', uri)
  if (model.getValue() !== content) {
    model.setValue(content)
  }
  const stale = [...importTargets.keys()].slice(
    0,
    Math.max(0, importTargets.size - MAX_TARGET_MODELS)
  )
  for (const oldest of stale) {
    importTargets.delete(oldest)
    monaco.editor.getModel(monaco.Uri.parse(oldest))?.dispose()
  }
  return model
}

async function importDefinition(
  monaco: MonacoNamespace,
  model: Monaco.editor.ITextModel,
  position: Monaco.Position,
  definitions: readonly Monaco.languages.Location[],
  token: Monaco.CancellationToken
): Promise<Monaco.languages.LocationLink | null> {
  const file = sourceFileOf(model)
  const rootPath = file ? importSourceRoot(file) : null
  if (!file || !rootPath) {
    return null
  }
  const modelUri = model.uri.toString()
  const request = findImportNavigationRequest(
    scanImportStatements(model.getValue()),
    model.getOffsetAt(position),
    definitions
      .filter((definition) => definition.uri.toString() === modelUri)
      .map((definition) => model.getOffsetAt(monacoStart(definition.range)))
  )
  const state = useAppStore.getState()
  const access = request ? createOpenFileImportAccess(state, file) : null
  if (!request || !access) {
    return null
  }
  const modulePath = await resolveModuleSpecifier(access, request.specifier, {
    fromFilePath: file.filePath,
    rootPath
  })
  const resolved = modulePath
    ? await followExport(access, modulePath, request.imported ?? '*', rootPath, 0)
    : null
  const relativePath = resolved ? getRelativePathInsideRoot(resolved.filePath, rootPath) : null
  if (!resolved || relativePath === null || token.isCancellationRequested || model.isDisposed()) {
    return null
  }
  const owner = getRuntimeTargetForFileOwner(state, file.worktreeId, file.runtimeEnvironmentId)
  const target = targetModel(
    monaco,
    {
      filePath: resolved.filePath,
      relativePath,
      worktreeId: file.worktreeId,
      runtimeEnvironmentId: owner?.kind === 'environment' ? owner.environmentId : null,
      ...(file.externalSshTargetId ? { externalSshTargetId: file.externalSshTargetId } : {})
    },
    resolved.content
  )
  const start = target.getPositionAt(resolved.offset)
  const word = resolved.offset > 0 ? target.getWordAtPosition(start) : null
  const range = {
    startLineNumber: start.lineNumber,
    startColumn: start.column,
    endLineNumber: start.lineNumber,
    endColumn: word ? word.endColumn : start.column
  }
  return { uri: target.uri, range, targetSelectionRange: range }
}

function monacoStart(range: Monaco.IRange): Monaco.IPosition {
  return { lineNumber: range.startLineNumber, column: range.startColumn }
}

function openImportTarget(target: ImportTarget, line: number, column: number): void {
  const store = useAppStore.getState()
  const fileId = store.openFile(
    {
      filePath: target.filePath,
      relativePath: target.relativePath,
      worktreeId: target.worktreeId,
      runtimeEnvironmentId: target.runtimeEnvironmentId,
      ...(target.externalSshTargetId ? { externalSshTargetId: target.externalSshTargetId } : {}),
      language: detectLanguage(target.filePath),
      mode: 'edit'
    },
    { suppressActiveRuntimeFallback: target.runtimeEnvironmentId === null }
  )
  scheduleEditorLineReveal(useAppStore.getState, target.filePath, line, column, fileId)
}

/**
 * Follows TS/JS imports on Go to Definition (Cmd/Ctrl+Click, F12). The sandboxed worker only
 * knows open files, so it answers an imported name with its own import line.
 */
export function installMonacoImportDefinitions(monaco: MonacoNamespace): void {
  const languages = [
    {
      id: 'typescript',
      defaults: monaco.typescript.typescriptDefaults,
      getWorker: monaco.typescript.getTypeScriptWorker
    },
    {
      id: 'javascript',
      defaults: monaco.typescript.javascriptDefaults,
      getWorker: monaco.typescript.getJavaScriptWorker
    }
  ]
  for (const { id, defaults, getWorker } of languages) {
    const worker = (...uris: Monaco.Uri[]): Promise<unknown> =>
      getWorker().then((client) => client(...uris))
    const builtIn = new DefinitionAdapter(new LibFiles(worker), worker)
    // Wrap instead of adding a provider: two answers would turn every click into a peek list.
    defaults.setModeConfiguration({ ...defaults.modeConfiguration, definitions: false })
    monaco.languages.registerDefinitionProvider(id, {
      async provideDefinition(model, position, token) {
        const definitions = (await builtIn.provideDefinition(model, position, token)) ?? []
        if (token.isCancellationRequested || model.isDisposed()) {
          return definitions
        }
        const imported = await importDefinition(monaco, model, position, definitions, token).catch(
          () => null
        )
        return imported ? [imported] : definitions
      }
    })
  }
  monaco.editor.registerEditorOpener({
    openCodeEditor(_source, resource, selectionOrPosition) {
      const target = importTargets.get(resource.toString())
      if (!target) {
        return false
      }
      const at = !selectionOrPosition
        ? { lineNumber: 1, column: 1 }
        : 'startLineNumber' in selectionOrPosition
          ? monacoStart(selectionOrPosition)
          : selectionOrPosition
      openImportTarget(target, at.lineNumber, at.column)
      return true
    }
  })
}
