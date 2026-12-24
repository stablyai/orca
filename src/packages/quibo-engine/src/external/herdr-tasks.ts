import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { plainHttpsUrl } from '../tickets/ticket-facts'
import type { ExternalPullRequest } from '../contracts'
import { pageIdOf } from './notion-cards'

export type HerdrTask = {
  key: string
  folder: string
  /** Moved to `_done` or `_archive`, or its phase says so. */
  over: boolean
  /** False when its state could not be read, so nothing is known but that it exists. */
  read: boolean
  phase: string | null
  flow: string | null
  title: string | null
  pageId: string | null
  url: string | null
  pullRequests: ExternalPullRequest[]
  /** What an agent should read instead of starting its research over. */
  documents: string[]
}

const fact = z.looseObject({
  state: z.string().nullish(),
  checks: z.string().nullish(),
  reviewDecision: z.string().nullish(),
  draft: z.boolean().nullish()
})
const listedPr = z.union([
  z.string(),
  z.looseObject({
    repo: z.string(),
    number: z.number().int().positive(),
    url: z.string().nullish(),
    state: z.string().nullish()
  })
])
const stateSchema = z.looseObject({
  title: z.string().nullish(),
  phase: z.string().nullish(),
  flow: z.string().nullish(),
  synthetic: z.boolean().nullish(),
  links: z.looseObject({ ticket: z.string().nullish() }).nullish(),
  prs: z.array(listedPr).nullish(),
  prFacts: z.record(z.string(), z.unknown()).nullish()
})
type State = z.infer<typeof stateSchema>

const KEY = /^[A-Z]+-\d+$/
const LISTED = /^([\w.-]+)#(\d+)(?:\s*\((\w+))?/
const STATES = { open: 'open', draft: 'draft', merged: 'merged', closed: 'closed' } as const
const CI = { success: 'passing', failure: 'failing', error: 'failing', pending: 'pending' } as const
const REVIEW = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'changes',
  REVIEW_REQUIRED: 'pending',
  NONE: 'none'
} as const

function named<T>(names: Readonly<Record<string, T>>, value: string | null | undefined): T | null {
  return value && Object.hasOwn(names, value) ? names[value] : null
}

/** Its pull requests as herdr recorded them, which may be behind GitHub. */
function recorded({ prs, prFacts }: State, owner: string): ExternalPullRequest[] {
  const found = new Map<string, ExternalPullRequest>()
  for (const entry of prs ?? []) {
    const match = typeof entry === 'string' ? LISTED.exec(entry) : null
    const [repo, number, said] =
      typeof entry === 'string'
        ? [match?.[1], Number(match?.[2]), match?.[3]]
        : [entry.repo.split('/').at(-1), entry.number, entry.state]
    if (!repo || !number) {
      continue
    }
    const parsed = fact.safeParse(prFacts?.[`${repo}#${number}`])
    const facts = parsed.success ? parsed.data : null
    const state = named(STATES, (facts?.state ?? said)?.toLowerCase())
    found.set(`${repo}#${number}`, {
      repo,
      number,
      url: `https://github.com/${owner}/${repo}/pull/${number}`,
      state: state === 'open' && facts?.draft ? 'draft' : state,
      ci: named(CI, facts?.checks?.toLowerCase()),
      review: named(REVIEW, facts?.reviewDecision?.toUpperCase())
    })
  }
  return [...found.values()]
}

async function readTask(
  key: string,
  folder: string,
  over: boolean,
  owner: string
): Promise<HerdrTask | null> {
  const names = await readdir(folder, { withFileTypes: true })
  const documents = names
    .filter((entry) => (entry.isFile() ? entry.name.endsWith('.md') : entry.name === 'briefs'))
    .map(({ name }) => join(folder, name))
    .sort()
  let state: State | null = null
  try {
    state = stateSchema.parse(JSON.parse(await readFile(join(folder, 'state.json'), 'utf8')))
  } catch {
    // Missing or half written: the ticket exists, but nothing it says is known.
  }
  if (state?.synthetic) {
    return null
  }
  const link = state?.links?.ticket ?? null
  const phase = state?.phase?.trim().toLowerCase() ?? null
  return {
    key,
    folder,
    over: over || phase === 'done',
    read: state !== null,
    phase,
    flow: state?.flow ?? null,
    title: state?.title ?? null,
    pageId: link ? pageIdOf(link) : null,
    url: plainHttpsUrl(link),
    pullRequests: state ? recorded(state, owner) : [],
    documents
  }
}

/** Every ticket folder, read only. One still at work wins over an older one with the same key. */
export async function readHerdrTasks(root: string, owner: string): Promise<HerdrTask[]> {
  const tasks = new Map<string, HerdrTask>()
  for (const part of ['', '_done', '_archive']) {
    const parent = join(root, part)
    const entries = await readdir(parent, { withFileTypes: true }).catch((error: unknown) => {
      if (part === '') {
        throw error
      }
      return []
    })
    for (const entry of entries) {
      if (entry.isDirectory() && KEY.test(entry.name) && !tasks.has(entry.name)) {
        const task = await readTask(entry.name, join(parent, entry.name), part !== '', owner)
        if (task) {
          tasks.set(entry.name, task)
        }
      }
    }
  }
  return [...tasks.values()]
}
