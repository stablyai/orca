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
  listTrackedChanges,
  readBaseSources,
  resolveComparisonBase,
  runGit
} from '../../git/pr-diff-base/changed-sources.mjs'
import {
  classifyNodeServerChanges,
  collectNodeServerInputs
} from '../../node-server/qualification/node-server-change-scope.mjs'

// CI picks jobs by path. A file that moves out of a listed folder would silently lose them.

const ROUTING = 'config/scripts/workflow/source-routing'
const NODE_SERVER_WORKFLOW = '.github/workflows/node-server-tests.yml'
const PR_WORKFLOW = '.github/workflows/pr.yml'
const RULE_PATHS = ['.github/workflows', ROUTING, 'package.json', '.oxfmtrc.json']
const OVERRIDE_ENV = 'ORCA_ALLOW_LOST_CI_JOBS'
const OVERRIDE_LABEL = 'allow-lost-ci-jobs'

// `matchesGlob` wildcards skip names that start with a dot; GitHub's do not.
const showDotNames = (value) => value.replace(/(^|\/)\./g, '$1\0.')

/** GitHub's `paths:` rule: the last pattern that matches decides. */
export function matchesPathFilter(patterns, file) {
  const last = patterns.findLast((pattern) =>
    path.posix.matchesGlob(showDotNames(file), showDotNames(pattern.replace(/^!/, '')))
  )
  return last !== undefined && !last.startsWith('!')
}

/** The classifier outputs that a job or step of `pr.yml` reads; one it only publishes starts nothing. */
function readOutputs({ jobs }) {
  const { outputs: _published, ...codePaths } = jobs.code_paths
  const text = JSON.stringify({ ...jobs, code_paths: codePaths })
  return new Set([...text.matchAll(/\.outputs\.([\w-]+)/g)].map(([, name]) => name))
}

/** The `pull_request` settings of a workflow, or null when it has no such trigger. */
export function pullRequestTrigger({ on }) {
  if (typeof on === 'string' || Array.isArray(on)) {
    return [on].flat().includes('pull_request') ? {} : null
  }
  return Object.hasOwn(on, 'pull_request') ? (on.pull_request ?? {}) : null
}

/** A lookup of what CI starts when only `file` changes: `job -> the list that picks it`. */
export async function loadJobSelector(root, routingRoot = root) {
  const load = (file) => import(pathToFileURL(path.join(routingRoot, ROUTING, file)).href)
  const { classifyPrJobs, PR_CHECK_JOBS } = await load('pr-code-change-scope.mjs')
  const { hasWslSourceChange, selectPrE2eSpecs } = await load('pr-e2e-source-routing.mjs')
  const workflows = globSync('*.{yml,yaml}', { cwd: path.join(root, '.github/workflows') })
    .map((name) => {
      const file = `.github/workflows/${name}`
      const workflow = parse(readFileSync(path.join(root, file), 'utf8'))
      return { file, workflow, trigger: pullRequestTrigger(workflow) }
    })
    .filter(({ trigger }) => trigger)
  const read = readOutputs(workflows.find(({ file }) => file === PR_WORKFLOW).workflow)
  const prJobs = PR_CHECK_JOBS.filter((job) => read.has(job))
  return (file) => {
    const started = new Map()
    const classified = classifyPrJobs([file])
    for (const job of prJobs.filter((name) => classified[name])) {
      const list = job.startsWith('package')
        ? 'pr-package-test-paths.mjs'
        : 'pr-code-change-scope.mjs'
      started.set(`pr.yml ${job}`, `${ROUTING}/${list}`)
    }
    const e2e = [...selectPrE2eSpecs([file]), ...(hasWslSourceChange([file]) ? ['pr.yml wsl'] : [])]
    for (const job of e2e) {
      started.set(job, `${ROUTING}/pr-e2e-source-routing.mjs`)
    }
    for (const { file: workflow, trigger } of workflows) {
      if (!trigger.paths || matchesPathFilter(trigger.paths, file)) {
        started.set(workflow, workflow)
      }
    }
    return started
  }
}

/** Jobs that `before` starts for a renamed file's old path and `after` does not start for its new one. */
export function findLostJobs(renames, before, after) {
  // Specs and workflows are named by path, so a renamed one is still the same job.
  const newPaths = new Map(renames.map(({ basePath, file }) => [basePath, file]))
  const current = (name) => newPaths.get(name) ?? name
  return renames.flatMap(({ basePath, file }) => {
    const started = after(file)
    return [...before(basePath)]
      .map(([job, list]) => ({ basePath, file, job: current(job), list: current(list) }))
      .filter(({ job }) => !started.has(job))
  })
}

/** The server workflow starts for whole folders, then its own import check can skip every test. */
export async function dropSkippedServerTests(lost, collect) {
  const real = []
  for (const loss of lost) {
    const runs = async (file, options) =>
      (await classifyNodeServerChanges([file], collect, options)).shouldRun
    if (
      loss.job !== NODE_SERVER_WORKFLOW ||
      (await runs(loss.basePath, { deferGraph: true })) ||
      (await runs(loss.file))
    ) {
      real.push(loss)
    }
  }
  return real
}

/** The base's CI rules, written to a folder of their own so its real classifiers can run. */
async function loadBaseJobSelector(root, comparisonBase) {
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
      .split('\0')
      .filter(Boolean)
    const sources = new Map(
      readBaseSources(root, comparisonBase, files).map(({ file, source }) => [file, source])
    )
    const unread = files.filter((file) => !sources.has(file))
    if (unread.length > 0) {
      throw new Error(
        `Could not read the base's CI rules at ${comparisonBase}: ${unread.join(', ')}`
      )
    }
    for (const [file, source] of sources) {
      const target = path.join(folder, file)
      mkdirSync(path.dirname(target), { recursive: true })
      writeFileSync(target, source)
    }
    // A base without the classifiers (this change moves them) is judged by today's.
    return await loadJobSelector(folder, existsSync(path.join(folder, ROUTING)) ? folder : root)
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

export async function main(
  root = process.cwd(),
  requestedBase = process.argv.slice(2).find((argument) => argument !== '--')
) {
  const comparisonBase = resolveComparisonBase(root, requestedBase)
  const renames = listTrackedChanges(root, comparisonBase).filter(
    ({ file, basePath }) => file && basePath && file !== basePath
  )
  if (renames.length === 0) {
    return 0
  }
  let serverInputs
  const lost = await dropSkippedServerTests(
    findLostJobs(
      renames,
      await loadBaseJobSelector(root, comparisonBase),
      await loadJobSelector(root)
    ),
    () => (serverInputs ??= collectNodeServerInputs({ root }))
  )
  if (lost.length === 0) {
    return 0
  }
  for (const [job, files] of Map.groupBy(lost, (loss) => loss.job)) {
    console.error(
      `\nNo longer starts "${job}" (picked in ${files[0].list}; add the new path there):`
    )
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
