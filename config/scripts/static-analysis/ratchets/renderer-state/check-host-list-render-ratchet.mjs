import process from 'node:process'
import { pathToFileURL } from 'node:url'
import {
  countPerFile,
  readTrackedSourcesMatching,
  runCountRatchet
} from '../../ratchet-baseline/ratchet-baseline.mjs'
import { stripComments } from '../../ratchet-baseline/strip-comments.mjs'

// Ratchet direct host-row JSX downward: >10k imported SSH hosts once crashed renderer; use bounded searchable host-picker.

const BASELINE_PATH = 'config/host-list-render-baseline.txt'
const SCAN_ROOT = 'src/renderer/src'
const PRIMITIVE_DIR = 'src/renderer/src/components/host-picker/'
const HEADER = [
  '# JSX mapped straight over a host collection, per file, outside components/host-picker.',
  '# This is a RATCHET: counts may only go DOWN. Draw host lists with HostCombobox or',
  '# useBoundedHostRows. Prune after a fix: pnpm check:host-list-render-ratchet --prune'
]

// `<name>.map(` where the name says host/target/ssh/machine.
const HOST_COLLECTION_MAP = /(?:[hH]ost|[tT]arget|[sS]sh|SSH|[mM]achine)\w*\.map\(/
// The same, where the callback returns JSX directly.
const HOST_COLLECTION_JSX_MAP = new RegExp(
  String.raw`\b[\w.]*${HOST_COLLECTION_MAP.source}\s*(?:\([^()]*\)|\w+)\s*=>\s*(?:\(\s*)?<`,
  'g'
)

export function isScannedPath(rel) {
  return (
    rel.startsWith(`${SCAN_ROOT}/`) &&
    rel.endsWith('.tsx') &&
    !/\.(test|spec)\.tsx$/.test(rel) &&
    !rel.startsWith(PRIMITIVE_DIR)
  )
}

export function countHostCollectionJsxMaps(sourceText, file) {
  // Parsing every file that maps anything would more than double this check's time.
  if (!HOST_COLLECTION_MAP.test(sourceText)) {
    return 0
  }
  return stripComments(sourceText, file).match(HOST_COLLECTION_JSX_MAP)?.length ?? 0
}

export function collectHostListRenderCounts(root = process.cwd()) {
  return countPerFile(
    readTrackedSourcesMatching(root, [SCAN_ROOT], ['.map('], isScannedPath),
    countHostCollectionJsxMaps
  )
}

export function main(root = process.cwd(), arg = undefined) {
  return runCountRatchet(
    {
      name: 'host-list-render',
      baselinePath: BASELINE_PATH,
      header: HEADER,
      collect: collectHostListRenderCounts,
      unit: 'host collection JSX map(s)',
      fix: [
        'A host list can hold every configured SSH host (10k+ for a generated ~/.ssh/config).',
        'Draw it through src/renderer/src/components/host-picker: HostCombobox for a single',
        'choice, useBoundedHostRows (+ HostListSearchField, HostListOverflowNote) for a checklist.'
      ]
    },
    root,
    arg
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main(process.cwd(), process.argv[2]))
}
