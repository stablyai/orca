import { spawnSync } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import {
  readChangedSources,
  resolveComparisonBase
} from '../../../git/pr-diff-base/changed-sources.mjs'
import {
  canAliasSharedImports,
  findRelativeSharedImports,
  rewriteSharedImports
} from '../../../workspace/source-imports/relative-shared-imports.mjs'

// Counts only the files a change touches, before and after: moving a file, or editing one that
// already has relative imports, never asks its author to convert lines that were there.

const SCRIPT =
  'config/scripts/static-analysis/ratchets/source-budget/check-relative-shared-import-ratchet.mjs'

/**
 * What a pull request branched too early to know: this check, or `#shared/*` in mobile. CI tests the
 * branch merged with main, so without this its author would learn the rule from a red run.
 */
function unknownToBranch(root) {
  const git = (...args) => {
    const { error, signal, status } = spawnSync('git', args, { cwd: root, stdio: 'ignore' })
    if (status === null) {
      throw error ?? new Error(`git ${args[0]} was killed by ${signal}`)
    }
    return status === 0
  }
  if (
    process.env.GITHUB_EVENT_NAME !== 'pull_request' ||
    !git('rev-parse', '--verify', 'HEAD^2^{tree}')
  ) {
    return { check: false, mobile: false }
  }
  return {
    check: !git('cat-file', '-e', `HEAD^2:${SCRIPT}`),
    mobile: !git('grep', '-qF', '#shared/*', 'HEAD^2', '--', 'mobile/tsconfig.json')
  }
}

/** The imports whose module the file did not import this way at the base. */
function addedImports(imports, baseImports) {
  const left = new Map()
  for (const { alias } of baseImports) {
    left.set(alias, (left.get(alias) ?? 0) + 1)
  }
  return imports.filter(({ alias }) => {
    const count = left.get(alias) ?? 0
    left.set(alias, count - 1)
    return count <= 0
  })
}

export function main(root = process.cwd(), argv = process.argv.slice(2)) {
  const unknown = unknownToBranch(root)
  if (unknown.check) {
    console.log('relative-shared-import skipped: this branch is older than the check.')
    return 0
  }
  const changes = readChangedSources(
    root,
    resolveComparisonBase(root),
    (file) =>
      (canAliasSharedImports(file) && !(unknown.mobile && file.startsWith('mobile/'))) ||
      file.startsWith('src/shared/')
  )
  const exists = (file) => existsSync(path.join(root, file))
  // Imports of a module this change moves still count at the base.
  const basePaths = new Set(changes.map(({ basePath }) => basePath))
  const existed = (file) => basePaths.has(file) || exists(file)
  const added = []
  let before = 0
  let now = 0
  for (const { file, basePath, source, baseSource } of changes) {
    const imports = source === null ? [] : findRelativeSharedImports(file, source, exists)
    const baseImports =
      baseSource === null ? [] : findRelativeSharedImports(basePath, baseSource, existed)
    now += imports.length
    before += baseImports.length
    const fresh = addedImports(imports, baseImports)
    if (fresh.length > 0) {
      added.push({ file, source, imports: fresh })
    }
  }
  if (now <= before) {
    console.log(
      `relative-shared-import OK — changed files import src/shared by relative path ${now} times (${before} before this change).`
    )
    return 0
  }
  if (argv.includes('--fix')) {
    for (const { file, source, imports } of added) {
      writeFileSync(path.join(root, file), rewriteSharedImports(source, imports))
    }
    console.log(`Rewrote the new imports in ${added.length} files. Run oxfmt on them next.`)
    return 0
  }
  for (const { file, imports } of added) {
    for (const { line, specifier, alias } of imports) {
      console.error(`::error file=${file},line=${line}::${file}:${line} ${specifier} -> ${alias}`)
    }
  }
  console.error(`
This change adds ${now - before} relative imports of src/shared. Import it as #shared/… instead; to rewrite the ones above:
  node ${SCRIPT} --fix`)
  return 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main())
}
