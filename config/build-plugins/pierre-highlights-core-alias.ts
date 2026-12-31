import { resolve } from 'node:path'
import type { Plugin } from 'vite'

const CORE_ENTRY = resolve(
  'src/renderer/src/lib/syntax-highlighting/pierre-highlights-core-entry.ts'
)

/** Renderer only: one top-level await anywhere turns off chunk merging for the whole bundle. */
export function createPierreHighlightsCoreAliasPlugin(): Plugin {
  return {
    name: 'orca-pierre-highlights-core-alias',
    enforce: 'pre',
    resolveId: {
      filter: { id: /^@pierre\/highlights$/ },
      handler(source, importer) {
        if (
          source !== '@pierre/highlights' ||
          !importer?.replaceAll('\\', '/').includes('/@pierre/diffs/')
        ) {
          return null
        }
        return CORE_ENTRY
      }
    }
  }
}
