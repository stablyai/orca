import type * as Monaco from 'monaco-editor'
import { pluginSyntaxRevisionKey } from '@/store/plugins/syntax/plugin-syntax-failures'
import {
  matchPluginSyntax,
  PLUGIN_PROTECTED_CORE_LANGUAGES,
  usePluginSyntaxStore
} from '@/store/plugins/syntax/plugin-syntax-packs'
import { syntaxFilePath } from './plugin-syntax-editor-options'
import { acquirePluginSyntaxLanguage } from './plugin-syntax-runtime'
import { encodePluginSyntaxTokens } from './plugin-syntax-token-legend'
import { SYNTAX_OVERLAY_TOKEN_TYPES } from './pierre-range-legend'
import { pierreRangeTokens } from './pierre-range-tokens'
import { MDX_LANGUAGE_ID } from './register-markdown'

type Model = Monaco.editor.ITextModel
type PluginResult = { version: number; key: string; data: Uint32Array }
const pluginResults = new WeakMap<Model, PluginResult>()

async function pluginRangeTokens(
  model: Model,
  path: string,
  range: Monaco.Range,
  token: Monaco.CancellationToken
): Promise<Uint32Array | null> {
  const syntax = matchPluginSyntax(usePluginSyntaxStore.getState().entries, path, 'overlay')
  if (!syntax) {
    pluginResults.delete(model)
    return null
  }
  const key = pluginSyntaxRevisionKey(syntax)
  const version = model.getVersionId()
  let result = pluginResults.get(model)
  if (result?.version !== version || result.key !== key) {
    const lease = acquirePluginSyntaxLanguage(syntax)
    if (!lease) {
      return null
    }
    try {
      const data = await lease.engine.tokenize(model, token)
      if (
        !data ||
        token.isCancellationRequested ||
        model.isDisposed() ||
        model.getVersionId() !== version
      ) {
        return null
      }
      result = { version, key, data }
      pluginResults.set(model, result)
    } finally {
      lease.release()
    }
  }

  // Worker quads are sorted by absolute, zero-based line. Monaco replaces only this range.
  const { data } = result
  let start = 0
  while (start < data.length && data[start] < range.startLineNumber - 1) {
    start += 4
  }
  let end = start
  while (end < data.length && data[end] < range.endLineNumber) {
    end += 4
  }
  return data.subarray(start, end)
}

/** Paint through Monaco's range API while retaining the core language's editing services. */
export function registerSyntaxOverlays(monaco: Pick<typeof Monaco, 'languages' | 'editor'>): void {
  monaco.languages.registerDocumentRangeSemanticTokensProvider(
    [...PLUGIN_PROTECTED_CORE_LANGUAGES, MDX_LANGUAGE_ID],
    {
      getLegend: () => ({ tokenTypes: SYNTAX_OVERLAY_TOKEN_TYPES, tokenModifiers: [] }),
      onDidChange: (notify) => ({
        dispose: usePluginSyntaxStore.subscribe((state, previous) => {
          if (state.entries !== previous.entries) {
            notify()
          }
        })
      }),
      async provideDocumentRangeSemanticTokens(model, range, token) {
        const version = model.getVersionId()
        const path = syntaxFilePath(model)
        const stale = (): boolean =>
          token.isCancellationRequested ||
          model.isDisposed() ||
          model.getVersionId() !== version ||
          syntaxFilePath(model) !== path
        const plugin = await pluginRangeTokens(model, path, range, token)
        if (stale()) {
          return null
        }
        const data = plugin ?? (await pierreRangeTokens(monaco, model, path, range, token))
        return stale() ? null : { data: data ? encodePluginSyntaxTokens(data) : new Uint32Array() }
      }
    }
  )
}
