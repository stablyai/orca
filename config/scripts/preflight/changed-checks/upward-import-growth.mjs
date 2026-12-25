import ts from 'typescript-api'
import { sourceImportPath } from '../../workspace/source-imports/source-import-path.mjs'
import { isGrowthExempt } from './growth-rule-scope.mjs'

const WAY_OUT = 'upward-import-ok:'
// A lower layer that imports the layer above it cannot be loaded, tested or reused without it.
// Type-only imports count too: the type belongs in the lower layer.
const LAYERS = [
  {
    lower: /^src\/renderer\/src\/(?:lib|store|hooks|runtime)\//,
    // components/ui holds the primitives every layer may use.
    upper: /^src\/renderer\/src\/components\/(?!ui\/)/,
    advice:
      'Renderer lib/, store/, hooks/ and runtime/ sit below components/. Move what you need down into the lower layer and import it from the component.'
  },
  {
    lower: /^src\/main\/runtime\//,
    upper: /^src\/main\/ipc\//,
    advice:
      'src/main/runtime also runs without a window. Move the logic out of the IPC handler into its own src/main/<domain> folder and call it from both.'
  }
]

/** The way-out comment sits above the import, whose module path may be lines below its first line. */
function hasWayOut(lines, pathLine) {
  const start = /^\s*\}/.test(lines[pathLine])
    ? lines.findLastIndex((text, line) => line < pathLine && /^\s*(?:import|export)\b/.test(text))
    : pathLine
  return lines[start - 1]?.includes(WAY_OUT) ?? false
}

/** Imports from `file` into the layer above; one module counts once per file. */
function upwardImports(file, source, { lower, upper }) {
  if (!file || source === null || !lower.test(file) || isGrowthExempt(file)) {
    return []
  }
  const imports = new Map()
  const lines = source.split(/\r?\n/)
  for (const { fileName: specifier, pos } of ts.preProcessFile(source, true, true).importedFiles) {
    const target = sourceImportPath(file, specifier)
    const line = source.slice(0, pos).split('\n').length - 1
    if (target && upper.test(target) && !imports.has(target) && !hasWayOut(lines, line)) {
      imports.set(target, { file, specifier, target, line: line + 1 })
    }
  }
  return [...imports.values()]
}

/**
 * Imports of modules above that no changed file of the layer imported before, when they outnumber the ones dropped.
 * So an import may move to another file, as in a split, or follow a renamed module.
 */
export function scanUpwardImportGrowth(changes) {
  return LAYERS.flatMap((layer) => {
    const now = changes.flatMap(({ file, source }) => upwardImports(file, source, layer))
    const before = changes.flatMap(({ basePath, baseSource }) =>
      upwardImports(basePath, baseSource, layer)
    )
    const targetsNow = new Set(now.map(({ target }) => target))
    const targetsBefore = new Set(before.map(({ target }) => target))
    if (targetsNow.size <= targetsBefore.size) {
      return []
    }
    return now
      .filter(({ target }) => !targetsBefore.has(target))
      .map(({ file, specifier, line }) => ({
        filename: file,
        code: 'upward-import',
        message: `New import of \`${specifier}\`, which is in the layer above. ${layer.advice} If the lower layer has to call up, take a narrow host interface that the upper layer implements. If neither works, put \`// ${WAY_OUT} <reason>\` on the line above the import.`,
        labels: [{ span: { line } }],
        restores: [{ file, text: specifier }]
      }))
  })
}
