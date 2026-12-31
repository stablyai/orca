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

async function loadSource(syntaxId: string): Promise<PluginGrammarSource | null> {
  const payload = parsePluginSyntaxNavigationPayload(
    await window.api.plugins.loadSyntaxNavigation(syntaxId)
  )
  return (
    payload && {
      wasm: decodeBase64Bytes(payload.grammarBase64),
      definitionQuery: payload.definitions
    }
  )
}

function toGrammarSpec(syntax: PluginSyntaxMetadata): PluginGrammarSpec {
  const id: PluginGrammarId = `${syntax.id}@${syntax.revision}`
  let source: Promise<PluginGrammarSource | null> | undefined
  return {
    id,
    family: id,
    extensions: syntax.extensions,
    filenames: syntax.filenames,
    load: () =>
      (source ??= loadSource(syntax.id).catch(() => {
        source = undefined
        return null
      }))
  }
}

function sync(syntaxes: readonly PluginSyntaxMetadata[]): void {
  setPluginGrammarSpecs(
    syntaxes
      .filter((syntax) => syntax.navigation)
      .map(
        (syntax) => findPluginGrammarSpec(pluginSyntaxRevisionKey(syntax)) ?? toGrammarSpec(syntax)
      )
  )
}

/** Keeps editor navigation in step with the enabled plugins. */
export function installPluginNavigationGrammars(): () => void {
  sync(usePluginSyntaxStore.getState().entries)
  return usePluginSyntaxStore.subscribe((state) => sync(state.entries))
}
