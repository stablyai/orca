import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import {
  readChangedSources,
  resolveComparisonBase
} from '../../../git/pr-diff-base/changed-sources.mjs'
import { dropReverts } from '../../../git/pr-diff-base/revert-history.mjs'
import { isGrowthEnforced } from '../../../preflight/changed-checks/growth-rule-scope.mjs'
import { findNewOwnFileExports } from '../../module-exports/new-own-file-exports.mjs'
import { findUnreadExports, readModuleGraph } from '../../module-exports/unused-exports.mjs'
import { findUnusedFiles } from '../../module-exports/unused-files.mjs'
import { runCountRatchet, runEntryRatchet } from '../../ratchet-baseline/ratchet-baseline.mjs'

const SOURCE = /\.[cm]?[jt]sx?$/

const RATCHET = {
  name: 'unused-export',
  baselinePath: 'config/unused-export-baseline.txt',
  header: [
    '# Exports in src/ and mobile/ that nothing reads, as "<file name> <export>" so a folder move changes nothing.',
    '# RATCHET: this list may only SHRINK. Compile-time proofs have no reader by design; the rest wait for a decision.',
    '# Prune after deleting or wiring one: pnpm check:unused-export-ratchet --prune'
  ],
  fix: [
    'No file reads this export, not even its own, so it is dead code or a feature that lost its caller.',
    'Delete it, or add the missing call. Tests, config/ and .github/ scripts count as readers.',
    'If something outside the repo reads the whole module, add it to NOT_GUARDED in module-exports/unused-exports.mjs.'
  ]
}

const FILE_RATCHET = {
  name: 'unused-file',
  baselinePath: 'config/unused-file-baseline.txt',
  pruneCommand: 'pnpm check:unused-export-ratchet --prune',
  header: [
    '# Files in src/ and mobile/ that the app never reaches: at most tests, fixtures and each other import them.',
    '# RATCHET: this list may only SHRINK. Each row says why the file is still here, as "1 <path> # <why>".',
    '# Prune after deleting or wiring one: pnpm check:unused-export-ratchet --prune'
  ],
  unit: 'file(s) the app never reaches',
  requireWhy: 'Say what will use the file, with the PR or issue',
  fix: [
    '',
    'The app never reaches these files; at most tests and fixtures import them. For each one:',
    '- Its caller is gone: delete the file with its tests.',
    '- Work in progress: add the file in the PR that first uses it. If it has to land before that, add the row',
    '    1 <path> # <what will use it, with the PR or issue>',
    '  to config/unused-file-baseline.txt. The PR that uses it drops the row with pnpm check:unused-export-ratchet --prune.',
    '- Only tests need it: give it a test name, such as thing.test-fixture.ts, or move it to tests/.',
    '- Something starts it by path (a page, a worker, a generator): add it to ENTRIES in module-exports/unused-files.mjs.'
  ]
}

/** Pull requests opened from here on fail; older ones and local runs only get the warning. */
const OWN_FILE_RULE_FROM = '2026-12-31T00:00:00Z'

/** Changed files now and at the base; null when git cannot tell what the base is. */
function readChanges(root) {
  try {
    const base = resolveComparisonBase(root)
    return { base, changes: readChangedSources(root, base, (file) => SOURCE.test(file)) }
  } catch {
    return null
  }
}

/** Compares with the base, so exports that were already there need no list. Returns 1 when it fails. */
function checkNewOwnFileExports(root, ownFile) {
  const changed = readChanges(root)
  if (!changed) {
    console.log('new own-file exports skipped: git has no base to compare with.')
    return 0
  }
  const enforced = isGrowthEnforced(OWN_FILE_RULE_FROM)
  const added = findNewOwnFileExports(changed.changes, ownFile)
  let failures = 0
  for (const finding of dropReverts(root, changed.base, added, { mayFetch: enforced })) {
    const { file, name, line, isRevert } = finding
    const fails = enforced && isRevert === false
    const message = `${file}:${line} ${name} is only used here: drop \`export\`, or say above it why it is exported ("Exported for …").`
    console.error(`::${fails ? 'error' : 'warning'} file=${file},line=${line}::${message}`)
    if (!fails) {
      console.error(`warning: ${message}`)
    }
    failures += Number(fails)
  }
  return failures > 0 ? 1 : 0
}

function importedBy(importers) {
  if (importers.length === 0) {
    return 'Nothing imports it.'
  }
  const more = importers.length > 2 ? ` and ${importers.length - 2} more` : ''
  return `Imported only by ${importers.slice(0, 2).join(', ')}${more}.`
}

export async function main(root = process.cwd(), arg = undefined) {
  const graph = await readModuleGraph(root)
  const { unused, ownFile } = findUnreadExports(graph)
  const entries = unused.map(({ file, name }) => `${path.posix.basename(file)} ${name}`)
  const collect = () => [...new Set(entries)].sort()
  const exportsResult = runEntryRatchet({ ...RATCHET, collect }, root, arg)
  const files = findUnusedFiles(graph)
  const filesResult = runCountRatchet(
    {
      ...FILE_RATCHET,
      collect: () => new Map([...files.keys()].map((file) => [file, 1])),
      detail: (file) => importedBy(files.get(file) ?? [])
    },
    root,
    arg
  )
  const ownFileResult = checkNewOwnFileExports(root, ownFile)
  return exportsResult || filesResult || ownFileResult
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(await main(process.cwd(), process.argv[2]))
}
