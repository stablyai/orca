// The live L12 runs make real workers push branches, so they run only on the scratch repository,
// pinned by name and GitHub id, and only with an explicit go. Branch cleanup deletes exactly the
// `orca/delegation/<attempt>` branches the run's own evidence names, and nothing else.
import { execFile } from 'node:child_process'
import { readFileSync, realpathSync } from 'node:fs'
import { promisify } from 'node:util'
import { githubSlugOfUrl } from '../../../../src/main/cloud-bots/delegation/cloud-delegation-environment'
import { L12_SCRATCH, l12DelegationBranch } from './l12-driver'

const run = promisify(execFile)

export { L12_SCRATCH }

export type GitHubRepoRead = (fullName: string) => Promise<{ fullName: string; id: number }>

/** `gh api repos/<owner>/<repo>`: a read as the operator's own GitHub login. */
export const ghRepoRead: GitHubRepoRead = async (fullName) => {
  const { stdout } = await run('gh', ['api', `repos/${fullName}`, '--jq', '{full_name, id}'], {
    timeout: 30_000
  })
  const parsed = JSON.parse(stdout) as { full_name: string; id: number }
  return { fullName: parsed.full_name, id: parsed.id }
}

const SCRATCH_PREFIXES = ['l12-unpushed-', 'l12-unreachable-']

/**
 * Every check before any live step: the explicit go, overrides that only confirm the pin, the clone's
 * origin, the `--repo` selector resolving to that clone, and GitHub's own name and id for it. Then
 * removes R3/R4 scratch refs an interrupted earlier run left (local branches and fake tracking refs).
 */
export async function verifyL12Target(input: {
  clone: string
  /** The path `orca repo show --repo <selector>` resolves to. */
  repoPath: string
  env: NodeJS.ProcessEnv
  readGitHub: GitHubRepoRead
}): Promise<{ swept: string[] }> {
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
  for (const ref of refs) {
    await git('update-ref', '-d', ref)
  }
  return { swept: refs }
}

const ATTEMPT_ID = /^cbd_[0-9a-f]{24}$/

/** The branches the given evidence files' own attempts pushed: never a prefix scan of the remote. */
export function l12CleanupPlan(evidenceFiles: string[]): string[] {
  const branches = new Set<string>()
  for (const file of evidenceFiles) {
    const evidence = JSON.parse(readFileSync(file, 'utf8')) as { attempts?: unknown }
    for (const id of Array.isArray(evidence.attempts) ? evidence.attempts : []) {
      if (typeof id === 'string' && ATTEMPT_ID.test(id)) {
        branches.add(l12DelegationBranch(id))
      }
    }
  }
  return [...branches]
}

/** Deletes the planned branches that exist on origin, one exact ref each; dry unless `apply`. */
export async function cleanupL12Branches(input: {
  clone: string
  branches: string[]
  apply: boolean
}): Promise<{ present: string[]; deleted: string[] }> {
  const git = async (...args: string[]) =>
    (await run('git', args, { cwd: input.clone, timeout: 120_000 })).stdout.trim()
  const present: string[] = []
  for (const branch of input.branches) {
    if (await git('ls-remote', 'origin', `refs/heads/${branch}`)) {
      present.push(branch)
    }
  }
  const deleted: string[] = []
  if (input.apply) {
    for (const branch of present) {
      await git('push', 'origin', '--delete', `refs/heads/${branch}`)
      deleted.push(branch)
    }
  }
  return { present, deleted }
}
