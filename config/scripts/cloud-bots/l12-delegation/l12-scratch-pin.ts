// The live L12 runs make real workers push branches, so they run only on the scratch repository,
// pinned by name and GitHub id, and only with an explicit go. Nothing is ever deleted by a prefix
// scan: cleanup deletes exactly the worker branches and local scratch refs a run's own evidence names,
// only when asked to (`--apply`).
import { execFile } from 'node:child_process'
import { readFileSync, realpathSync } from 'node:fs'
import { promisify } from 'node:util'
import { githubSlugOfUrl } from '../../../../src/main/cloud-bots/delegation/cloud-delegation-environment'
import { L12_SCRATCH, l12DelegationBranch } from './l12-driver'
import { recordOf } from './l12-json'

const run = promisify(execFile)

export { L12_SCRATCH }

export type GitHubRepoRead = (fullName: string) => Promise<{ fullName: string; id: number }>

/** `gh api repos/<owner>/<repo>`: a read as the operator's own GitHub login. */
export const ghRepoRead: GitHubRepoRead = async (fullName) => {
  const { stdout } = await run('gh', ['api', `repos/${fullName}`, '--jq', '{full_name, id}'], {
    timeout: 30_000
  })
  const parsed = recordOf(JSON.parse(stdout))
  if (typeof parsed.full_name !== 'string' || typeof parsed.id !== 'number') {
    throw new Error(`gh api repos/${fullName} did not answer with full_name and id.`)
  }
  return { fullName: parsed.full_name, id: parsed.id }
}

const SCRATCH_PREFIXES = ['l12-unpushed-', 'l12-unreachable-']
/** A local ref a run made for R3/R4, as the evidence records it. */
const SCRATCH_REF = /^refs\/(heads|remotes\/origin)\/l12-(unpushed|unreachable)-[a-z0-9-]+$/

/**
 * Every check before any live step: the explicit go, overrides that only confirm the pin, the clone's
 * origin, the `--repo` selector resolving to that clone, and GitHub's own name and id for it. It runs
 * before the first worker-start. Scratch refs an interrupted earlier run left are only listed.
 */
export async function verifyL12Target(input: {
  clone: string
  /** The path `orca repo show --repo <selector>` resolves to. */
  repoPath: string
  env: NodeJS.ProcessEnv
  readGitHub: GitHubRepoRead
}): Promise<{ leftovers: string[] }> {
  const { env } = input
  if (env.L12_LIVE_GO !== '1') {
    throw new Error('Set L12_LIVE_GO=1 to run L12 live; it starts real workers in Orca Cloud.')
  }
  if (env.L12_SCRATCH_REPO !== undefined && env.L12_SCRATCH_REPO !== L12_SCRATCH.fullName) {
    throw new Error(`L12_SCRATCH_REPO may only confirm ${L12_SCRATCH.fullName}.`)
  }
  if (env.L12_SCRATCH_REPO_ID !== undefined && env.L12_SCRATCH_REPO_ID !== String(L12_SCRATCH.id)) {
    throw new Error(`L12_SCRATCH_REPO_ID may only confirm ${L12_SCRATCH.id}.`)
  }
  const git = async (...args: string[]) =>
    (await run('git', args, { cwd: input.clone, timeout: 60_000 })).stdout.trim()
  const origin = githubSlugOfUrl(await git('remote', 'get-url', 'origin'))
  if (origin !== L12_SCRATCH.fullName) {
    throw new Error(
      `--clone's origin is ${origin ?? 'not GitHub'}; L12 runs only on ${L12_SCRATCH.fullName}.`
    )
  }
  if (realpathSync(input.repoPath) !== realpathSync(input.clone)) {
    throw new Error('--repo does not resolve to --clone.')
  }
  const github = await input.readGitHub(L12_SCRATCH.fullName)
  if (github.fullName.toLowerCase() !== L12_SCRATCH.fullName || github.id !== L12_SCRATCH.id) {
    throw new Error(
      `GitHub answers ${github.fullName} (${github.id}) for ${L12_SCRATCH.fullName}; expected id ${L12_SCRATCH.id}.`
    )
  }
  const refs = (
    await git('for-each-ref', '--format=%(refname)', 'refs/heads/', 'refs/remotes/origin/')
  )
    .split('\n')
    .filter((ref) => SCRATCH_PREFIXES.some((p) => ref.split('/').at(-1)?.startsWith(p)))
  return { leftovers: refs.filter(Boolean) }
}

const ATTEMPT_ID = /^cbd_[0-9a-f]{24}$/

export type L12CleanupPlan = { branches: string[]; scratchRefs: string[] }

/** What the given evidence files' own runs made: their attempts' branches and their scratch refs. */
export function l12CleanupPlan(evidenceFiles: string[]): L12CleanupPlan {
  const branches = new Set<string>()
  const scratchRefs = new Set<string>()
  for (const file of evidenceFiles) {
    const evidence = recordOf(JSON.parse(readFileSync(file, 'utf8')))
    for (const id of Array.isArray(evidence.attempts) ? evidence.attempts : []) {
      if (typeof id === 'string' && ATTEMPT_ID.test(id)) {
        branches.add(l12DelegationBranch(id))
      }
    }
    for (const ref of Array.isArray(evidence.scratchRefs) ? evidence.scratchRefs : []) {
      if (typeof ref === 'string' && SCRATCH_REF.test(ref)) {
        scratchRefs.add(ref)
      }
    }
  }
  return { branches: [...branches], scratchRefs: [...scratchRefs] }
}

/** Deletes the planned refs that exist (worker branches on origin, scratch refs here), one exact ref each; dry unless `apply`. */
export async function cleanupL12Refs(input: {
  clone: string
  plan: L12CleanupPlan
  apply: boolean
}): Promise<{ present: string[]; deleted: string[] }> {
  const git = async (...args: string[]) =>
    (await run('git', args, { cwd: input.clone, timeout: 120_000 })).stdout.trim()
  const present: string[] = []
  const local: string[] = []
  for (const branch of input.plan.branches) {
    if (await git('ls-remote', 'origin', `refs/heads/${branch}`)) {
      present.push(branch)
    }
  }
  for (const ref of input.plan.scratchRefs) {
    if ((await git('for-each-ref', '--format=%(refname)', ref)).split('\n').includes(ref)) {
      local.push(ref)
    }
  }
  const deleted: string[] = []
  if (input.apply) {
    for (const branch of present) {
      await git('push', 'origin', '--delete', `refs/heads/${branch}`)
      deleted.push(branch)
    }
    for (const ref of local) {
      await git('update-ref', '-d', ref)
      deleted.push(ref)
    }
  }
  return { present: [...present, ...local], deleted }
}
