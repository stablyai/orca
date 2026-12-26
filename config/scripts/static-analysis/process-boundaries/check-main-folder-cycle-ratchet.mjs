import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { sourceImportPath } from '../../workspace/source-imports/source-import-path.mjs'
import {
  isProductTypeScriptPath,
  readTrackedSources,
  runEntryRatchet
} from '../ratchet-baseline/ratchet-baseline.mjs'
import { isTestOnlySourcePath } from './test-only-source-path.mjs'

// Two src/main folders that import each other cannot be read, tested or moved apart.
// Type-only imports count too: a type in the wrong folder ties the two just the same.

const FOLDER = /^src\/main\/([^/]+)\/./
// A regex, because parsing all of src/main takes ten times as long and finds the same imports.
const IMPORT = /\b(?:from|import|require)\s*\(?\s*(['"])([^'"\n]+)\1/g
const SHOWN_IMPORTS = 3
const PRUNE = 'pnpm check:ratchets main-folder-cycle --prune'

/** `{ 'bots -> git': ['src/main/bots/x.ts imports ../git/y', ...] }` for each folder that imports another. */
function collectFolderImports(sources) {
  const imports = new Map()
  for (const [file, text] of sources) {
    const from = FOLDER.exec(file)?.[1]
    if (!from) {
      continue
    }
    for (const [, , specifier] of text.matchAll(IMPORT)) {
      const to = FOLDER.exec(`${sourceImportPath(file, specifier) ?? ''}/index`)?.[1]
      if (to && to !== from) {
        const edge = `${from} -> ${to}`
        imports.set(edge, [...(imports.get(edge) ?? []), `${file} imports ${specifier}`])
      }
    }
  }
  return imports
}

function mutualFolderPairs(imports) {
  return [...imports.keys()]
    .map((edge) => edge.split(' -> '))
    .filter(([from, to]) => from < to && imports.has(`${to} -> ${from}`))
    .map((pair) => pair.join(' <-> '))
    .sort()
}

function describePair(pair, imports) {
  const [a, b] = pair.split(' <-> ')
  return [`${a} -> ${b}`, `${b} -> ${a}`].flatMap((edge) => {
    const found = imports.get(edge)
    const hidden = found.length - SHOWN_IMPORTS
    return [
      `  ${edge} (${found.length})`,
      ...found.slice(0, SHOWN_IMPORTS).map((line) => `    ${line}`),
      ...(hidden > 0 ? [`    and ${hidden} more`] : [])
    ]
  })
}

export function main(root = process.cwd(), arg = undefined) {
  const imports = collectFolderImports(
    readTrackedSources(
      root,
      ['src/main'],
      (file) => isProductTypeScriptPath(file) && !isTestOnlySourcePath(file)
    )
  )
  return runEntryRatchet(
    {
      name: 'main-folder-cycle',
      baselinePath: 'config/main-folder-cycle-baseline.txt',
      pruneCommand: PRUNE,
      header: [
        '# Folders directly under src/main that import each other. RATCHET: this list may only SHRINK.',
        `# Prune after removing one: ${PRUNE}`
      ],
      collect: () => mutualFolderPairs(imports),
      detail: (pair) => describePair(pair, imports).join('\n'),
      fix: [
        'These src/main folders did not import each other before. Drop one direction, usually the one with fewer imports:',
        '- a type or helper that only the other folder needs: move its declaration there;',
        '- one that both need: move it to the lower-level folder, or to src/shared if other processes use it;',
        '- a call back up: pass in a function or a narrow interface instead of importing it.'
      ]
    },
    root,
    arg
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main(process.cwd(), process.argv[2]))
}
