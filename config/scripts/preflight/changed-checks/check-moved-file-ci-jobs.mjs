import {
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { parse } from 'yaml'
import {
  listChangedFiles,
  readBaseSources,
  resolveComparisonBase,
  runGit
} from '../../git/pr-diff-base/changed-sources.mjs'

// CI picks jobs by path. A file that moves out of a listed folder would silently lose them.

const ROUTING = 'config/scripts/workflow/source-routing'
const RULE_PATHS = ['.github/workflows', ROUTING, 'package.json', '.oxfmtrc.json']
const OVERRIDE_ENV = 'ORCA_ALLOW_LOST_CI_JOBS'
const OVERRIDE_LABEL = 'allow-lost-ci-jobs'

/** GitHub's `paths:` rule: the last pattern that matches decides. */
export function matchesPathFilter(patterns, file) {
  const last = patterns.findLast((pattern) =>
    path.posix.matchesGlob(file, pattern.replace(/^!/, ''))
  )
  return last !== undefined && !last.startsWith('!')
}

/** Every job the CI rules in `root` start by path: `name -> { list, starts(file) }`. */
async function loadJobs(root) {
  const load = (file) => import(pathToFileURL(path.join(root, ROUTING, file)).href)
  const { classifyPrJobs, PR_CHECK_JOBS } = await load('pr-code-change-scope.mjs')
  const { PR_E2E_SOURCE_ROUTES } = await load('pr-e2e-source-routing.mjs')
  const jobs = new Map()
  for (const job of PR_CHECK_JOBS) {
    const list = job.startsWith('package')
      ? 'pr-package-test-paths.mjs'
      : 'pr-code-change-scope.mjs'
    jobs.set(`pr.yml ${job}`, {
      list: `${ROUTING}/${list}`,
      starts: (file) => classifyPrJobs([file])[job]
    })
  }
  for (const { id, matches } of PR_E2E_SOURCE_ROUTES) {
    jobs.set(`e2e ${id}`, { list: `${ROUTING}/pr-e2e-source-routing.mjs`, starts: matches })
  }
  for (const name of globSync('*.{yml,yaml}', { cwd: path.join(root, '.github/workflows') })) {
    const list = `.github/workflows/${name}`
    const patterns = parse(readFileSync(path.join(root, list), 'utf8')).on?.pull_request?.paths
    if (patterns) {
      jobs.set(`workflow ${name}`, { list, starts: (file) => matchesPathFilter(patterns, file) })
    }
  }
  return jobs
}

/** Jobs that `before` starts for a renamed file's old path and `after` does not start for its new one. */
export function findLostJobs(renames, before, after) {
  return renames.flatMap(({ basePath, file }) =>
    [...after]
      .filter(([job, { starts }]) => before.get(job)?.starts(basePath) && !starts(file))
      .map(([job, { list }]) => ({ basePath, file, job, list }))
  )
}

/** The base's CI rules, written to a folder of their own so its real classifiers can run. */
async function loadBaseJobs(root, comparisonBase) {
  const folder = mkdtempSync(path.join(tmpdir(), 'orca-base-ci-rules-'))
  try {
    const files = runGit(root, [
      'ls-tree',
      '-r',
      '-z',
      '--name-only',
      comparisonBase,
      '--',
      ...RULE_PATHS
    ])
    for (const { file, source } of readBaseSources(
      root,
      comparisonBase,
      files.split('\0').filter(Boolean)
    )) {
      const target = path.join(folder, file)
      mkdirSync(path.dirname(target), { recursive: true })
      writeFileSync(target, source)
    }
    // A change that moves the classifiers themselves is judged by today's rules on both sides.
    return await loadJobs(existsSync(path.join(folder, ROUTING)) ? folder : root)
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

export async function main(
  root = process.cwd(),
  requestedBase = process.argv.slice(2).find((argument) => argument !== '--')
) {
  const comparisonBase = resolveComparisonBase(root, requestedBase)
  const renames = listChangedFiles(root, comparisonBase).filter(
    ({ file, basePath }) => file && basePath && file !== basePath
  )
  if (renames.length === 0) {
    return 0
  }
  const lost = findLostJobs(renames, await loadBaseJobs(root, comparisonBase), await loadJobs(root))
  if (lost.length === 0) {
    return 0
  }
  for (const [job, files] of Map.groupBy(lost, (loss) => loss.job)) {
    console.error(`\nNo longer starts "${job}" (add the new path in ${files[0].list}):`)
    for (const { basePath, file } of files) {
      console.error(`  ${file} (was ${basePath})`)
    }
  }
  if (process.env[OVERRIDE_ENV] === 'true') {
    console.error(`\nwarning: ${lost.length} lost CI job(s) allowed by ${OVERRIDE_ENV}.`)
    return 0
  }
  console.error(
    `\nMoved files lost ${lost.length} CI job(s). If a job never tested the file, say so in the pull request, add the label ${OVERRIDE_LABEL} and push again; locally, set ${OVERRIDE_ENV}=true.`
  )
  return 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(await main())
}
