import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { BrokerProcesses, ChildResult } from './broker-process'
import { BrokerRefusal, type BrokerAnswer, type BrokerOperation } from './broker-request'
import { answerThread } from './broker-review-thread'

export type GithubTarget = { slug: string; token: string }
type PullOperation = Extract<
  BrokerOperation,
  {
    kind:
      | 'pr-open'
      | 'pr-view'
      | 'pr-edit'
      | 'pr-comment'
      | 'pr-checks'
      | 'issue-view'
      | 'thread-answer'
  }
>

const OpenPullsSchema = lazyZodSchema(() =>
  z.array(
    z.object({
      number: z.number(),
      url: z.string(),
      headRefName: z.string(),
      isCrossRepository: z.boolean()
    })
  )
)

const answerOf = ({ code, stdout, stderr }: ChildResult): BrokerAnswer =>
  code === 0
    ? { ok: true, output: stdout }
    : { ok: false, output: [stdout, stderr].filter((part) => part.trim()).join('\n') }

function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** The reads the engine makes, each in the one form it makes them in and only for this repository. */
export function isEngineRead(args: readonly string[], slug: string): boolean {
  const [group, action, ...rest] = args
  if (group === 'pr' && action === 'list') {
    const [flag, repository, ...filters] = rest
    const known = /^--(?:head|search|state|limit|json)=[^\r\n]*$/
    return flag === '-R' && repository === slug && filters.every((filter) => known.test(filter))
  }
  if (group === 'pr' && action === 'view') {
    const [number, flag, repository, fields, ...more] = rest
    return (
      /^\d+$/.test(number ?? '') &&
      flag === '-R' &&
      repository === slug &&
      /^--json=[A-Za-z,]+$/.test(fields ?? '') &&
      more.length === 0
    )
  }
  if (group === 'api' && action === 'graphql') {
    return isReviewQuery(rest, slug)
  }
  const path = new RegExp(
    `^repos/${escaped(slug)}/(?:actions/runs\\?[\\w=&%.:+-]*|actions/runs/\\d+/attempts/\\d+|pulls/\\d+(?:/files\\?[\\w=&]*)?)$`
  )
  return group === 'api' && path.test(action ?? '') && rest.length === 0
}

/** One query, on one pull request of this repository. */
function isReviewQuery(args: readonly string[], slug: string): boolean {
  const fields = new Map<string, string>()
  for (let index = 0; index < args.length; index += 2) {
    const [name, ...value] = (args[index + 1] ?? '').split('=')
    // Only `-F` reads files, so it may carry nothing but the number.
    const raw = args[index] === '-f' && ['query', 'owner', 'name', 'after'].includes(name)
    const number = args[index] === '-F' && name === 'number' && /^\d+$/.test(value.join('='))
    if ((!raw && !number) || fields.has(name)) {
      return false
    }
    fields.set(name, value.join('='))
  }
  const query = fields.get('query') ?? ''
  const repositories = query.match(/\brepository\s*\([^)]*\)/g) ?? []
  return (
    `${fields.get('owner')}/${fields.get('name')}` === slug &&
    fields.has('number') &&
    /^\s*query\s*\(/.test(query) &&
    !/\b(?:mutation|subscription|node|organization|user|viewer|search)\b/.test(query) &&
    repositories.length === 1 &&
    /^repository\s*\(\s*owner:\s*\$owner,\s*name:\s*\$name\s*\)$/.test(repositories[0])
  )
}

function ghFor(processes: BrokerProcesses, { token }: GithubTarget) {
  // Always set: without it `gh` would look for a login of this computer.
  return (args: string[], input?: string) => processes.gh(args, { env: { GH_TOKEN: token }, input })
}

export async function readForEngine(
  processes: BrokerProcesses,
  target: GithubTarget,
  args: string[]
): Promise<BrokerAnswer> {
  if (!isEngineRead(args, target.slug)) {
    throw new BrokerRefusal('Quibo does not run this GitHub command.')
  }
  return answerOf(await ghFor(processes, target)(args))
}

/** Proves that the saved token opens this repository, without changing anything. */
export async function mayWriteTo(
  processes: BrokerProcesses,
  target: GithubTarget
): Promise<boolean> {
  const { code, stdout } = await ghFor(
    processes,
    target
  )(['api', `repos/${target.slug}`, '--jq', '.permissions.push'])
  return code === 0 && stdout.trim() === 'true'
}

export async function runGithubOperation(
  processes: BrokerProcesses,
  target: GithubTarget,
  operation: PullOperation,
  { branch, base }: { branch: string; base: string }
): Promise<BrokerAnswer> {
  const gh = ghFor(processes, target)
  const { slug } = target
  if (operation.kind === 'issue-view') {
    return answerOf(await gh(['issue', 'view', String(operation.number), '-R', slug, '--comments']))
  }
  const listed = await gh([
    'pr',
    'list',
    '-R',
    slug,
    `--head=${branch}`,
    '--state=open',
    '--json=number,url,headRefName,isCrossRepository'
  ])
  if (listed.code !== 0) {
    return answerOf(listed)
  }
  // A fork's branch can have the same name.
  const own = OpenPullsSchema.parse(JSON.parse(listed.stdout)).find(
    (pull) => pull.headRefName === branch && !pull.isCrossRepository
  )
  if (operation.kind === 'pr-open') {
    return own
      ? { ok: true, output: own.url }
      : answerOf(
          await gh(
            [
              'pr',
              'create',
              '-R',
              slug,
              `--base=${base}`,
              `--head=${branch}`,
              `--title=${operation.title}`,
              '--body-file=-'
            ],
            operation.body
          )
        )
  }
  if (!own) {
    throw new BrokerRefusal(`No open pull request belongs to ${branch}. Open one first.`)
  }
  const number = String(own.number)
  switch (operation.kind) {
    case 'pr-view':
      return answerOf(await gh(['pr', 'view', number, '-R', slug, '--comments']))
    case 'pr-checks':
      return answerOf(await gh(['pr', 'checks', number, '-R', slug]))
    case 'pr-comment':
      return answerOf(
        await gh(['pr', 'comment', number, '-R', slug, '--body-file=-'], operation.body)
      )
    case 'thread-answer':
      return answerOf(await answerThread(gh, { slug, number: own.number }, operation))
    case 'pr-edit': {
      const { title, body } = operation
      if (title === undefined && body === undefined) {
        throw new BrokerRefusal('Give a new title or a new body.')
      }
      // Not `gh pr edit`, which also asks for the right to read projects.
      const path = `repos/${slug}/pulls/${number}`
      return answerOf(
        await gh(
          ['api', '--method=PATCH', path, '--input=-', '--jq=.html_url'],
          JSON.stringify({ title, body })
        )
      )
    }
  }
}
