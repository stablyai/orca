// The immutable Git input of a delegation: the GitHub repository and the exact commit its source ref
// names here. Orca Cloud checks out that commit with no branch fallback, so a commit that exists only
// on this computer is refused before anything is reserved, with how to push it.
import { OrchestrationError } from '../../runtime/orchestration/orchestration-error'
import { githubSlugOfUrl } from './cloud-delegation-environment'

export type DelegationSource = {
  /** `owner/repo`. */
  slug: string
  repoUrl: string
  /** The ref as given (or HEAD), for messages. */
  ref: string
  commit: string
}

export type DelegationGit = (args: string[]) => Promise<string>

const NOTHING_STARTED = { effectsApplied: false } as const
const SHA = /^[0-9a-f]{40}$/

export async function resolveDelegationSource(input: {
  repoLabel: string
  slug: { owner: string; repo: string } | null
  /** `--base-branch`, else the repository's checked-out HEAD. */
  ref?: string
  git: DelegationGit
}): Promise<DelegationSource> {
  if (!input.slug) {
    throw new OrchestrationError(
      'cloud_repo_unsupported',
      `Orca Cloud workers clone from GitHub, and ${input.repoLabel} has no GitHub remote. Add one (or pick a GitHub project with --repo), or run the worker on this computer or a paired server. No effects were applied.`,
      NOTHING_STARTED
    )
  }
  const slug = `${input.slug.owner}/${input.slug.repo}`
  const ref = input.ref?.trim() || 'HEAD'
  const commit = await resolveCommit(input.git, ref)
  if (!commit) {
    throw new OrchestrationError(
      'invalid_argument',
      `${ref} does not name a commit in ${input.repoLabel}. Pass --base-branch with a branch that exists. No effects were applied.`,
      NOTHING_STARTED
    )
  }
  const pushed = (
    await input.git([
      'for-each-ref',
      '--contains',
      commit,
      '--count=1',
      '--format=%(refname)',
      ...(await trackingNamespaces(input.git, slug))
    ])
  ).trim()
  if (!pushed) {
    const branch = ref === 'HEAD' ? await currentBranch(input.git) : ref
    throw new OrchestrationError(
      'cloud_ref_unpushed',
      `Commit ${commit.slice(0, 12)} (${ref}) is only on this computer, so Orca Cloud can't check it out. Push it first${branch ? ` (git push -u origin ${branch})` : ''}, or pass --base-branch with a branch that is already on GitHub. No effects were applied.`,
      {
        ...NOTHING_STARTED,
        commit,
        ref,
        ...(branch ? { pushHint: `git push -u origin ${branch}` } : {})
      }
    )
  }
  return { slug, repoUrl: `https://github.com/${slug}.git`, ref, commit }
}

async function resolveCommit(git: DelegationGit, ref: string): Promise<string | null> {
  // A branch that exists only as origin's (a bot's base branch) still names a commit.
  for (const candidate of [ref, `refs/remotes/origin/${ref}`]) {
    const sha = await git([
      'rev-parse',
      '--verify',
      '--quiet',
      '--end-of-options',
      `${candidate}^{commit}`
    ])
      .then((out) => out.trim())
      .catch(() => '')
    if (SHA.test(sha)) {
      return sha
    }
    if (ref === 'HEAD') {
      break
    }
  }
  return null
}

/**
 * The remote-tracking refs of the remotes whose URL is this GitHub repository: a commit only on a fork
 * or another remote isn't one Orca Cloud can fetch. Every remote's when none matches (an unusual URL).
 */
async function trackingNamespaces(git: DelegationGit, slug: string): Promise<string[]> {
  const urls = await git(['config', '--get-regexp', '^remote\\..*\\.url$']).catch(() => '')
  const names = urls
    .split('\n')
    .map((line) => /^remote\.(.+)\.url\s+(.+)$/.exec(line.trim()))
    .filter(
      (match): match is RegExpExecArray =>
        match !== null && githubSlugOfUrl(match[2] ?? '') === slug.toLowerCase()
    )
    .map((match) => `refs/remotes/${match[1]}/`)
  return names.length > 0 ? names : ['refs/remotes/']
}

async function currentBranch(git: DelegationGit): Promise<string | null> {
  const name = await git(['symbolic-ref', '--quiet', '--short', 'HEAD'])
    .then((out) => out.trim())
    .catch(() => '')
  return name || null
}
