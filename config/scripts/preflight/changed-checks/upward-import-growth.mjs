import ts from 'typescript-api'
import { sourceImportPath } from '../../workspace/source-imports/source-import-path.mjs'
import { isTestOnlySourcePath } from '../../static-analysis/process-boundaries/test-only-source-path.mjs'
import { wasInFileBefore } from '../../git/pr-diff-base/changed-sources.mjs'

const WAY_OUT = 'upward-import-ok:'
// A lower layer that imports the layer above it cannot be loaded, tested or reused without it.
// Type-only imports count too: the type belongs in the lower layer.
const LAYERS = [
  {
    lower: /^src\/renderer\/src\/(?:lib|store|hooks|runtime)\//,
    upper: 'src/renderer/src/components/',
    advice:
      'Renderer lib/, store/, hooks/ and runtime/ sit below components/. Move what you need down into the lower layer and import it from the component.'
  },
  {
    lower: /^src\/main\/runtime\//,
    upper: 'src/main/ipc/',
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
  if (!file || source === null || !lower.test(file) || isTestOnlySourcePath(file)) {
    return []
  }
  const imports = new Map()
  const lines = source.split(/\r?\n/)
  for (const { fileName: specifier, pos } of ts.preProcessFile(source, true, true).importedFiles) {
    const target = sourceImportPath(file, specifier)
    const line = source.slice(0, pos).split('\n').length - 1
    if (target?.startsWith(upper) && !imports.has(target) && !hasWayOut(lines, line)) {
      imports.set(target, { file, specifier, target, line: line + 1 })
    }
  }
  return [...imports.values()]
}

/**
 * New imports into the layer above, when the change's files together hold more of them than before.
 * Comparing totals lets an import move between files or follow a renamed module.
 */
export function scanUpwardImportGrowth({ root, comparisonBase, changes }) {
  return LAYERS.flatMap((layer) => {
    const files = changes.map(({ file, source, basePath, baseSource }) => {
      const before = upwardImports(basePath, baseSource, layer)
      const known = new Set(before.map(({ target }) => target))
      const now = upwardImports(file, source, layer)
      return { before, now, added: now.filter(({ target }) => !known.has(target)) }
    })
    const growth = files.reduce((sum, { before, now }) => sum + now.length - before.length, 0)
    if (growth <= 0) {
      return []
    }
    return files
      .flatMap(({ added }) => added)
      .filter(({ file, specifier }) => !wasInFileBefore(root, comparisonBase, file, specifier))
      .map(({ file, specifier, line }) => ({
        filename: file,
        code: 'upward-import',
        message: `New import of \`${specifier}\`, which is in the layer above. ${layer.advice} If the lower layer has to call up, take a narrow host interface that the upper layer implements. If neither works, put \`// ${WAY_OUT} <reason>\` on the line above the import.`,
        labels: [{ span: { line } }]
      }))
  })
}
