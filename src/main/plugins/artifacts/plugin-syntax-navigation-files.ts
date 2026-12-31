import type { PluginSyntaxContribution } from '#shared/plugins/contributions/plugin-content-pack-contributions'
import {
  assertPlainTreeSitterParser,
  PLUGIN_NAVIGATION_GRAMMAR_MAX_BYTES,
  PLUGIN_NAVIGATION_QUERY_MAX_BYTES
} from '#shared/plugins/artifacts/plugin-navigation-grammar-artifact'
import { errorMessage } from '#shared/errors/error-message'
import {
  readContainedPluginArtifactBytes,
  readContainedPluginArtifactText
} from './plugin-contained-artifact'

export type PluginSyntaxNavigationFiles = { grammar: Buffer; definitions: string }

/** Reads a syntax's parser and query, refusing a parser that could run code outside WebAssembly. */
export async function readPluginSyntaxNavigation(
  rootDir: string,
  navigation: NonNullable<PluginSyntaxContribution['navigation']>
): Promise<PluginSyntaxNavigationFiles> {
  const [grammar, definitions] = await Promise.all([
    readContainedPluginArtifactBytes(
      rootDir,
      navigation.grammar,
      PLUGIN_NAVIGATION_GRAMMAR_MAX_BYTES
    ),
    readContainedPluginArtifactText(
      rootDir,
      navigation.definitions,
      PLUGIN_NAVIGATION_QUERY_MAX_BYTES
    )
  ])
  try {
    await assertPlainTreeSitterParser(new Uint8Array(grammar))
  } catch (error) {
    throw new Error(`navigation grammar ${navigation.grammar}: ${errorMessage(error)}`)
  }
  return { grammar, definitions }
}
