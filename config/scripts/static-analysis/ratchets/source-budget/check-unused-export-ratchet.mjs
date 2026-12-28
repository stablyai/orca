import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { findUnusedExports } from '../../module-exports/unused-exports.mjs'
import { runEntryRatchet } from '../../ratchet-baseline/ratchet-baseline.mjs'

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

export async function collectUnusedExportEntries(root = process.cwd()) {
  const unused = await findUnusedExports(root)
  return [...new Set(unused.map(({ file, name }) => `${path.posix.basename(file)} ${name}`))].sort()
}

export async function main(root = process.cwd(), arg = undefined) {
  const entries = await collectUnusedExportEntries(root)
  return runEntryRatchet({ ...RATCHET, collect: () => entries }, root, arg)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(await main(process.cwd(), process.argv[2]))
}
