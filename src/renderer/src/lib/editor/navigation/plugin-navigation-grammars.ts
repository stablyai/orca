import {
  parsePluginSyntaxNavigationPayload,
  type PluginSyntaxMetadata
} from '#shared/plugins/artifacts/plugin-syntax-artifact'
import { decodeBase64Bytes } from '@/lib/base64-bytes'
import { pluginSyntaxRevisionKey } from '@/store/plugins/syntax/plugin-syntax-failures'
import { usePluginSyntaxStore } from '@/store/plugins/syntax/plugin-syntax-packs'
import {
  findPluginGrammarSpec,
  setPluginGrammarSpecs,
  type PluginGrammarId,
  type PluginGrammarSource,
  type PluginGrammarSpec
} from './language-grammar-registry'

async function loadSource(syntax: PluginSyntaxMetadata): Promise<PluginGrammarSource> {
  const payload = parsePluginSyntaxNavigationPayload(
    await window.api.plugins.loadSyntaxNavigation(syntax.id)
  )
  // The plugin can update before this window hears of it.
  if (payload?.revision !== syntax.revision) {
    throw new Error('the plugin changed')
  }
  return {
    wasm: decodeBase64Bytes(payload.grammarBase64),
    definitionQuery: payload.definitions
  }
}

function toGrammarSpec(syntax: PluginSyntaxMetadata): PluginGrammarSpec {
  const id: PluginGrammarId = `${syntax.id}@${syntax.revision}`
  let source: Promise<PluginGrammarSource | null> | undefined
  return {
    id,
    syntaxId: syntax.id,
    family: id,
    extensions: syntax.extensions,
    filenames: syntax.filenames,
    load: () =>
      (source ??= loadSource(syntax).catch(() => {
        source = undefined
        return null
      }))
  }
}

function sync(syntaxes: readonly PluginSyntaxMetadata[]): void {
  setPluginGrammarSpecs(
    syntaxes
      .filter((syntax) => syntax.navigation)
      .map((syntax) => {
        const loaded = findPluginGrammarSpec(pluginSyntaxRevisionKey(syntax))
        // An update can change which files match without changing the revision.
        return { ...toGrammarSpec(syntax), ...(loaded && { load: loaded.load }) }
      })
  )
}

/** Keeps editor navigation in step with the enabled plugins. */
export function installPluginNavigationGrammars(): () => void {
  sync(usePluginSyntaxStore.getState().entries)
  return usePluginSyntaxStore.subscribe((state) => sync(state.entries))
}
