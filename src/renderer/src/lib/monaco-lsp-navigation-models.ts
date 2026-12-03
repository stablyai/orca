import type * as monacoTypes from 'monaco-editor'
import type { LspDocumentContext, LspLocation } from '../../../shared/lsp-types'
import { resolveLspNavigationPath } from './monaco-lsp-navigation'
import { detectLanguage } from '../../../shared/editor-language/editor-language-detect'
import { editorBufferPathKey } from '@/store/slices/editor/buffers/editor-buffer-identity'

type Preview = { model: monacoTypes.editor.ITextModel; owner: LspDocumentContext }
const requests = new Map<string, LspNavigationRequest>()
const previews = new Map<string, Preview[]>()
const MAX_PREVIEW_FILES = 50
const MAX_PREVIEW_CHARACTERS = 5_000_000

export function clearLspNavigationModels(modelUri: string): void {
  requests.delete(modelUri)
  disposePreviews(modelUri)
}

function disposePreviews(modelUri: string): void {
  const owned = previews.get(modelUri)
  previews.delete(modelUri)
  for (const preview of owned ?? []) {
    preview.model.dispose()
  }
}

export function getLspNavigationModelContext(
  model: monacoTypes.editor.ITextModel
): LspDocumentContext | undefined {
  for (const owned of previews.values()) {
    const preview = owned.find((entry) => entry.model === model)
    if (preview) {
      return preview.owner
    }
  }
  return undefined
}

export type LspNavigationRequest = { readonly modelUri: string }

/** Claim the model's preview slot when a request starts, so an older reply cannot replace a newer one. */
export function beginLspNavigationRequest(modelUri: string): LspNavigationRequest {
  const request = { modelUri }
  requests.set(modelUri, request)
  return request
}

export async function prepareLspNavigationModels(
  monaco: Pick<typeof monacoTypes, 'Range' | 'Uri' | 'editor'>,
  context: LspDocumentContext & { modelUri: string },
  locations: LspLocation[],
  isOwnerCurrent: () => boolean,
  openModelForFile?: (filePath: string) => monacoTypes.editor.ITextModel | undefined,
  request: LspNavigationRequest = beginLspNavigationRequest(context.modelUri)
): Promise<monacoTypes.languages.Location[]> {
  const isCurrent = (): boolean => isOwnerCurrent() && requests.get(context.modelUri) === request
  type ResolvedNavigationTarget = {
    location: LspLocation
    resource: monacoTypes.Uri
    path: { filePath: string; relativePath: string }
  }
  const targets = locations
    .map((location) => {
      const resource = monaco.Uri.parse(location.uri)
      const path = resolveLspNavigationPath(resource, context.worktreePath)
      return { location, resource, path }
    })
    .filter((target): target is ResolvedNavigationTarget => target.path !== null)
  const contextPathKey = editorBufferPathKey(context.filePath, false)
  const external = new Map(
    targets
      .filter((target) => editorBufferPathKey(target.path.filePath, false) !== contextPathKey)
      .map((target) => [editorBufferPathKey(target.path.filePath, false), target])
  )
  if (external.size > MAX_PREVIEW_FILES) {
    throw new Error('LSP navigation spans more than 50 files; narrow the symbol search.')
  }
  const created: Preview[] = []
  const uris = new Map<string, monacoTypes.Uri>()
  let characters = 0
  try {
    for (const [pathKey, target] of external) {
      if (!isCurrent()) {
        return []
      }
      const filePath = target.path.filePath
      const openModel = openModelForFile?.(filePath)
      const file = openModel
        ? { content: openModel.getValue(), isBinary: false }
        : await window.api.fs.readFile({ filePath, connectionId: context.connectionId })
      characters += file.content.length
      if (file.isBinary || characters > MAX_PREVIEW_CHARACTERS) {
        throw new Error('LSP navigation preview exceeds the text size limit.')
      }
      if (!isCurrent()) {
        return []
      }
      // Why: previews must not share models between SSH hosts or overwrite unsaved editor buffers.
      const uri = target.resource.with({
        query: `orca-lsp=${encodeURIComponent(context.documentId ?? context.modelUri)}&preview=${Math.random()}`
      })
      const model = monaco.editor.createModel(file.content, detectLanguage(filePath), uri)
      created.push({ model, owner: context })
      uris.set(pathKey, uri)
    }
    if (!isCurrent()) {
      return []
    }
    disposePreviews(context.modelUri)
    previews.set(context.modelUri, created.splice(0))
    return targets.map(({ location, path }) => {
      const targetPathKey = editorBufferPathKey(path.filePath, false)
      return {
        uri:
          targetPathKey === contextPathKey
            ? monaco.Uri.parse(context.modelUri)
            : (uris.get(targetPathKey) ?? monaco.Uri.parse(context.modelUri)),
        range: new monaco.Range(
          location.range.start.line + 1,
          location.range.start.character + 1,
          location.range.end.line + 1,
          location.range.end.character + 1
        )
      }
    })
  } finally {
    for (const preview of created) {
      preview.model.dispose()
    }
  }
}
