import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { sourcesAtBase } from '../../git/pr-diff-base/changed-sources.mjs'
import { readCompatTags } from '../compat-tags/compat-tags.mjs'
import {
  isProductTypeScriptPath,
  readTrackedSources,
  readTrackedSourcesMatching
} from '../ratchet-baseline/ratchet-baseline.mjs'

// Code kept for older versions is only ever deleted if it says when it may go.
// Counted against the change's base, so older code that says nothing needs no list.
// Capabilities are not checked: `pnpm compat:removable` reads their age from the release tags.

const ROOTS = ['src', 'mobile', 'cloud']
const TAG = 'COMPAT('

const isLegacyFile = (file) =>
  isProductTypeScriptPath(file) && path.posix.basename(file).toLowerCase().includes('legacy')

/** What says too little: legacy files without a tag, and tag names that no tag gives a condition for. */
function findUnstated(sources) {
  return {
    files: [...sources]
      .filter(
        ([file, text]) => isLegacyFile(file) && readCompatTags(new Map([[file, text]])).size === 0
      )
      .map(([file]) => file),
    tags: [...readCompatTags(sources).values()]
      .filter(({ conditions }) => conditions.size === 0)
      .map(({ name }) => `COMPAT(${name})`)
  }
}

export function main(root = process.cwd()) {
  const sources = new Map([
    ...readTrackedSources(root, ROOTS, isLegacyFile),
    ...readTrackedSourcesMatching(root, ROOTS, [TAG], isProductTypeScriptPath)
  ])
  const now = findUnstated(sources)
  const inRoots = (file) =>
    isProductTypeScriptPath(file) && ROOTS.some((dir) => file.startsWith(`${dir}/`))
  const before = findUnstated(sourcesAtBase(root, sources, inRoots))
  const grown = Object.keys(now).filter((kind) => now[kind].length > before[kind].length)
  if (grown.length === 0) {
    console.log(
      `compat-tag OK — ${now.files.length} older legacy files have no COMPAT tag, ${now.tags.length} tag names have no condition for removal.`
    )
    return 0
  }
  const added = grown.flatMap((kind) => now[kind].filter((item) => !before[kind].includes(item)))
  console.error(`::error::New code for older versions does not say when it may go: ${added.join(', ')}.
Write above it who needs it and when it can be deleted, in one of these forms:
  // COMPAT(<name>): older hosts do not send this; remove once hosts before v1.4.206 are refused.
  // COMPAT(<name>): old profiles store this field as text; revisit 2027-06-30.
"remove once <anything else>" passes too, but pnpm compat:removable can only judge the two forms above.
Each part of one piece of work can use the same <name>; only one of its tags needs a condition.
If a file with "legacy" in its name is not about older versions of Orca, name it after what it does.
See "Code for older versions" in docs/ARCHITECTURE.md.`)
  return 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main())
}
