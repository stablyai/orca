import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { githubSlug } from '../../reconciler/github'
import type { RunOutcome, WorkflowStep } from '../../contracts'
import type { Exec } from './orca-cli'
import { headCommit, pushBranch } from './git-workspace'

/** package.json scripts that regenerate checked-in bundles; each runs only where it is defined. */
export const DEFAULT_GENERATE_SCRIPTS = ['generate:quibo-factory-core']

export type PullRequestRef = { number: number; url: string }

export type Delivery = {
  /** What git printed when the branch could not be pushed; null once it is on the remote. */
  pushError: string | null
  pullRequest: PullRequestRef | null
  /** Things a person should know about, in the order they happened. */
  notes: string[]
}

export type DeliveryInput = {
  workspacePath: string
  remote: string
  branch: string
  /** The branch the pull request targets, without the remote. */
  base: string
  generateScripts: string[]
  title: string
  summary: string
}

const openPullRequests = z.array(z.object({ number: z.number(), url: z.string() }))
const packageScripts = z.object({ scripts: z.record(z.string(), z.unknown()).optional() })
// GitHub refuses bodies longer than 65536 characters.
const MAX_BODY = 60_000

/** Ticket ids lead the title when it has one; anything else is named after the engine ticket. */
export function pullRequestTitle(ticket: { number: number; title: string }): string {
  const firstLine = ticket.title.split('\n')[0].trim()
  const title = /^Q-\d+\b/.test(firstLine) ? firstLine : `Engine #${ticket.number}: ${firstLine}`
  return title.slice(0, 200)
}

/** Brings the ticket branch up to date, pushes it and opens its pull request. Never merges one. */
export async function deliverBranch(exec: Exec, input: DeliveryInput): Promise<Delivery> {
  const { workspacePath, remote, branch, base } = input
  const notes: string[] = []
  const git = (...args: string[]) => exec('git', args, workspacePath)
  const upstream = `${remote}/${base}`

  const fetched = (await git('fetch', remote, `+refs/heads/${base}:refs/remotes/${upstream}`)).code
  if (fetched !== 0) {
    notes.push(`${upstream} could not be fetched, so it was not merged.`)
  } else if ((await git('merge', '--no-edit', upstream)).code !== 0) {
    await git('merge', '--abort')
    notes.push(`${upstream} could not be merged cleanly; the branch was pushed without it.`)
  }
  await regenerate(exec, input, notes)

  const pushError = await pushBranch(exec, workspacePath, remote, branch)
  if (pushError !== null) {
    return { pushError, pullRequest: null, notes }
  }
  const ahead = await git('rev-list', '--count', `${upstream}..HEAD`)
  if (fetched !== 0 || ahead.code !== 0 || ahead.stdout.trim() === '0') {
    return { pushError, pullRequest: null, notes }
  }
  const pullRequest = await openPullRequest(exec, input, notes)
  return { pushError, pullRequest, notes }
}

async function regenerate(exec: Exec, input: DeliveryInput, notes: string[]): Promise<void> {
  const { workspacePath } = input
  const git = (...args: string[]) => exec('git', args, workspacePath)
  let defined: Record<string, unknown> = {}
  try {
    const manifest = await readFile(join(workspacePath, 'package.json'), 'utf8')
    defined = packageScripts.parse(JSON.parse(manifest)).scripts ?? {}
  } catch {
    return
  }
  const scripts = input.generateScripts.filter((name) => Object.hasOwn(defined, name))
  if (scripts.length === 0) {
    return
  }
  // Only the generator's own output may be committed, never something the agent left behind.
  const before = await git('status', '--porcelain')
  if (before.code !== 0 || before.stdout.trim() !== '') {
    notes.push('The checkout had uncommitted changes, so generated bundles were not refreshed.')
    return
  }
  for (const script of scripts) {
    if ((await exec('pnpm', ['run', script], workspacePath)).code !== 0) {
      notes.push(`\`pnpm run ${script}\` failed; generated files may be out of date.`)
      await git('reset', '--hard', 'HEAD')
      await git('clean', '-fd')
      return
    }
  }
  const after = await git('status', '--porcelain')
  if (after.code !== 0 || after.stdout.trim() === '') {
    return
  }
  const committed =
    (await git('add', '-A')).code === 0 &&
    (await git('commit', '-m', `Regenerate bundles (${scripts.join(', ')})`)).code === 0
  if (!committed) {
    notes.push('Regenerated bundles could not be committed.')
  }
}

async function openPullRequest(
  exec: Exec,
  input: DeliveryInput,
  notes: string[]
): Promise<PullRequestRef | null> {
  const { workspacePath, remote, branch, base } = input
  // The configured URL, not `remote get-url`: insteadOf rewrites must not hide the GitHub repo.
  const url = await exec('git', ['config', '--get', `remote.${remote}.url`], workspacePath)
  const slug = url.code === 0 ? githubSlug(url.stdout) : null
  if (!slug) {
    return null
  }
  const env = { GH_PROMPT_DISABLED: '1' }
  // Why -R: gh would otherwise pick a fork's upstream.
  const listed = await exec(
    'gh',
    ['pr', 'list', '-R', slug, `--head=${branch}`, '--state=open', '--json=number,url'],
    workspacePath,
    env
  )
  if (listed.code === 0) {
    try {
      const [existing] = openPullRequests.parse(JSON.parse(listed.stdout))
      if (existing) {
        return existing
      }
    } catch {
      // Fall through: creating reports a duplicate itself.
    }
  }
  const folder = await mkdtemp(join(tmpdir(), 'quibo-pr-'))
  try {
    const bodyFile = join(folder, 'body.md')
    // A file, not an argument: Windows caps command lines near 32k characters.
    await writeFile(bodyFile, bodyOf(input.summary, notes), { mode: 0o600 })
    const created = await exec(
      'gh',
      [
        'pr',
        'create',
        '-R',
        slug,
        `--base=${base}`,
        `--head=${branch}`,
        `--title=${input.title}`,
        `--body-file=${bodyFile}`
      ],
      workspacePath,
      env
    )
    const match = /(https:\/\/\S+\/pull\/(\d+))\s*$/.exec(created.stdout.trim())
    if (created.code !== 0 || !match) {
      notes.push('The pull request could not be opened.')
      return null
    }
    return { url: match[1], number: Number(match[2]) }
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

function bodyOf(summary: string, notes: string[]): string {
  const text = summary.trim() || 'The engine run finished without a summary.'
  const body = notes.length ? `${text}\n\n${notes.map((note) => `- ${note}`).join('\n')}` : text
  return body.slice(0, MAX_BODY)
}

/** The run summary as the ticket keeps it: the pull request and any notes follow it. */
export function summaryWithDelivery(summary: string, delivery: Delivery): string {
  const extra = [
    ...(delivery.pullRequest ? [`Pull request: ${delivery.pullRequest.url}`] : []),
    ...delivery.notes
  ]
  return extra.length ? `${summary.trim()}\n\n${extra.join('\n')}`.trim() : summary
}

/** The base a ticket branch merges and targets: the configured one without its remote, else main. */
export function pullRequestBase(remote: string, baseBranch: string | undefined): string {
  return baseBranch?.replace(`${remote}/`, '').replace(/^refs\/heads\//, '') || 'main'
}

/** A finished run on a ticket branch is done only once the branch is pushed. */
export async function deliverRun(
  exec: Exec,
  input: {
    workspacePath: string
    branch: string
    options: { remote: string; baseBranch?: string; generateScripts: string[] }
    ticket: { number: number; title: string }
    step: Pick<WorkflowStep, 'verdict'>
    summary: string
    cost: number
    /** The commit the agent ended on, when this is not the first try. */
    endedAt?: string | null
  }
): Promise<RunOutcome> {
  const { options, summary, cost } = input
  // Before the base is merged in: the report is about what the agent had in front of it.
  const tested = input.step.verdict
    ? {
        commit:
          input.endedAt === undefined ? await headCommit(exec, input.workspacePath) : input.endedAt
      }
    : {}
  const delivery = await deliverBranch(exec, {
    workspacePath: input.workspacePath,
    remote: options.remote,
    branch: input.branch,
    base: pullRequestBase(options.remote, options.baseBranch),
    generateScripts: options.generateScripts,
    title: pullRequestTitle(input.ticket),
    summary
  })
  if (delivery.pushError === null) {
    const delivered = await headCommit(exec, input.workspacePath)
    return {
      kind: 'done',
      cost,
      summary: summaryWithDelivery(summary, delivery),
      ...tested,
      delivered
    }
  }
  return {
    kind: 'blocked',
    cost,
    reason: 'the ticket branch could not be pushed',
    message: summary,
    errorOutput: delivery.pushError
  }
}

/** Finished work that stays local, because pushing needs a claim this engine can prove. */
export function unconfirmedRun(summary: string, cost: number): RunOutcome {
  const reason = 'finished but not pushed: claim not confirmed'
  return { kind: 'unknown', cost, reason, message: summary }
}
