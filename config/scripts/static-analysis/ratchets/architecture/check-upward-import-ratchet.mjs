import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { sourceImportPath } from '../../../workspace/source-imports/source-import-path.mjs'
import { collectModuleSpecifiers } from '../../module-requests/static-module-specifiers.mjs'
import { isTestOnlySourcePath } from '../../process-boundaries/test-only-source-path.mjs'
import {
  countPerFile,
  readTrackedSourcesMatching,
  runCountRatchet
} from '../../ratchet-baseline/ratchet-baseline.mjs'

// A lower layer that imports the layer above it cannot be loaded, tested or reused without it.
// Type-only imports count too: the type belongs in the lower layer.

const PRUNE_COMMAND =
  'node config/scripts/static-analysis/ratchets/architecture/check-upward-import-ratchet.mjs --prune'

const isScannedPath = (rel) => /\.tsx?$/.test(rel) && !isTestOnlySourcePath(rel)

/** Modules under `upper` that one file imports. */
function countUpwardImports(text, file, upper) {
  return collectModuleSpecifiers(file, text).filter((specifier) =>
    sourceImportPath(file, specifier)?.startsWith(upper)
  ).length
}

function upwardImportRatchet({ name, lower, upper, title, fix }) {
  // Every spelling of the path, alias or relative, names the layer's own folder.
  const folder = upper.split('/').at(-2)
  return {
    name,
    baselinePath: `config/${name}-baseline.txt`,
    unit: `import(s) of ${upper}`,
    header: [
      `# ${title}, as \`<count> <file>\`.`,
      '# This is a RATCHET: counts may only go DOWN. Move the shared code down (see fix text).',
      `# Prune after a fix: ${PRUNE_COMMAND}`
    ],
    collect: (root) =>
      countPerFile(readTrackedSourcesMatching(root, lower, [folder], isScannedPath), (text, file) =>
        countUpwardImports(text, file, upper)
      ),
    pruneCommand: PRUNE_COMMAND,
    fix
  }
}

const COLLABORATOR_ADVICE = [
  'If the lower layer has to call up, write a collaborator that takes a narrow host interface which the',
  'upper layer implements, as in src/main/runtime/integrations/git/runtime-git-staging-commands.ts.'
]

const RATCHETS = [
  upwardImportRatchet({
    name: 'renderer-upward-import',
    lower: ['lib', 'store', 'hooks', 'runtime'].map((folder) => `src/renderer/src/${folder}/`),
    upper: 'src/renderer/src/components/',
    title: 'Renderer lib, store, hooks and runtime files that import components/',
    fix: [
      'Renderer lib/, store/, hooks/ and runtime/ sit below components/ and may not import from it.',
      'Move the function or type you need down into the lower layer, and import it from the component.',
      ...COLLABORATOR_ADVICE
    ]
  }),
  upwardImportRatchet({
    name: 'runtime-ipc-import',
    lower: ['src/main/runtime/'],
    upper: 'src/main/ipc/',
    title: 'src/main/runtime files that import src/main/ipc',
    fix: [
      'src/main/runtime also runs without a window, so it may not import the IPC layer in src/main/ipc.',
      'Move the logic you need out of the handler into its own src/main/<domain> folder, and call it from both.',
      ...COLLABORATOR_ADVICE
    ]
  })
]

export function main(root = process.cwd(), arg = undefined) {
  return Math.max(...RATCHETS.map((ratchet) => runCountRatchet(ratchet, root, arg)))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main(process.cwd(), process.argv[2]))
}
