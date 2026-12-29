import process from 'node:process'
import { pathToFileURL } from 'node:url'
import {
  countPerFile,
  isProductTypeScriptPath,
  readTrackedSourcesMatching,
  runCountRatchet
} from '../ratchet-baseline/ratchet-baseline.mjs'
import { stripComments } from '../ratchet-baseline/strip-comments.mjs'

// A fallback that does not name its release can never be found again once older hosts are refused.

const ROOTS = ['src', 'mobile/src']
const CODE = 'method_not_found'
const HELPER = 'src/shared/older-versions/hosts-before.ts'
const HEADER = [
  '# Hand-written uses of method_not_found per file.',
  '# This is a RATCHET: counts may only go DOWN. A check that a host is too old for a method',
  `# uses isMethodMissing(error, HOSTS_BEFORE.<release>) from ${HELPER}.`,
  '# Hosts and fixtures that answer with the code, and lists of codes that are not about age, stay here.',
  '# Prune after a fix: pnpm check:ratchets method-missing --prune'
]

const isScannedPath = (file) => file !== HELPER && isProductTypeScriptPath(file)

export function main(root = process.cwd(), arg = undefined) {
  return runCountRatchet(
    {
      name: 'method-missing',
      baselinePath: 'config/method-missing-baseline.txt',
      header: HEADER,
      collect: () =>
        countPerFile(
          readTrackedSourcesMatching(root, ROOTS, [CODE], isScannedPath),
          (source, file) => stripComments(source, file).split(CODE).length - 1
        ),
      unit: `hand-written use(s) of ${CODE}`,
      pruneCommand: 'pnpm check:ratchets method-missing --prune',
      fix: [
        `Use isMethodMissing(error, HOSTS_BEFORE.<release>) from ${HELPER}.`,
        'The release is the first stable tag that has the method; add it to HOSTS_BEFORE if it is missing.',
        'See "Code for older versions" in docs/ARCHITECTURE.md.'
      ]
    },
    root,
    arg
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main(process.cwd(), process.argv[2]))
}
