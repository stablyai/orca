// Shared GitHub and Actions core doubles for the obsolete PR work tests.
import { cleanObsoletePrWork } from '../../../../.github/scripts/clean-obsolete-pr-work.mjs'

export const REPO_ID = 42
// Numeric repository ids: o/r is REPO_ID and every other name gets its own stable id.
const ids = new Map([['o/r', REPO_ID]])
export const idOf = (fullName) => {
  if (!ids.has(fullName)) {
    ids.set(fullName, 1000 + ids.size)
  }
  return ids.get(fullName)
}
export const repoRef = (fullName) =>
  Object.freeze({
    id: idOf(fullName),
    full_name: fullName,
    owner: { login: fullName.split('/')[0] }
  })
export const SAME_REPO = repoRef('o/r')
const repoUrl = (fullName) => `https://api.github.com/repos/${fullName}`
export const OLD_SHA = 'a'.repeat(40)
export const NEW_SHA = 'b'.repeat(40)
export const MUTATIONS = new Set(['cancelWorkflowRun', 'deleteActionsCacheById'])

export const httpError = (status) => Object.assign(new Error(`HTTP ${status}`), { status })

export function openPr(
  number,
  { sha = NEW_SHA, ref = `branch-${number}`, repo = 'o/r', base = 'o/r', ...times } = {}
) {
  const head = { sha, ref, repo: { id: idOf(repo), full_name: repo } }
  const pr = { number, state: 'open', merged_at: null, closed_at: null, head }
  const created_at = times.createdAt ?? '2026-12-05T08:00:00Z'
  return { ...pr, created_at, base: { repo: { id: idOf(base), full_name: base } } }
}

export function closedPr(
  number,
  { merged = false, closedAt = '2026-12-05T10:00:00Z', ...head } = {}
) {
  const merged_at = merged ? closedAt : null
  return { ...openPr(number, head), state: 'closed', merged_at, closed_at: closedAt }
}

export function prRun(id, number, overrides = {}) {
  const job = { id, event: 'pull_request', path: '.github/workflows/pr.yml', status: 'in_progress' }
  const head = { head_sha: OLD_SHA, head_branch: `branch-${number}`, head_repository: SAME_REPO }
  const link = {
    base: { repo: { id: REPO_ID, url: repoUrl('o/r') } },
    head: { repo: { id: REPO_ID, url: repoUrl('o/r') } }
  }
  const pull_requests = [{ number, ...link }]
  const times = { created_at: '2026-12-05T09:00:00Z', run_started_at: '2026-12-05T09:00:00Z' }
  const repository = { id: REPO_ID, full_name: 'o/r' }
  return { ...job, ...head, ...times, run_attempt: 1, repository, pull_requests, ...overrides }
}

export const cache = (id, ref) => ({ id, ref, key: `key-${id}`, size_in_bytes: 10 })

// A GitHub client double: every call is recorded; a failure hook or a missing record throws an HTTP error.
// prs[n] may be a list of states served in order (the last one repeats); pulls.list({ head }) answers from
// heads, or else from the PRs whose head owner:branch matches; rawGroups returns a concurrency-group body
// verbatim; runs are served 100 per page (runTotal overrides total_count); getWorkflowRun serves
// runViews[id] in order (the last one repeats) before the listed run; repos.get answers repository; and
// deleted caches leave the shared caches array.
export function fakeGithub(world = {}) {
  const { prs = {}, caches = [], runs = [], groups = {}, rawGroups = {}, heads = {} } = world
  const { failures = {}, runTotal, runViews = {} } = world
  const { repository = { id: REPO_ID, full_name: 'o/r' } } = world
  const calls = []
  const api = (name, produce) => async (params) => {
    calls.push({ name, params })
    const status = failures[name]?.(params)
    const data = status ? undefined : produce(params)
    if (data === undefined) {
      throw httpError(status || 404)
    }
    return { status: 200, ...(data?.page ? data : { data }) }
  }
  const current = (number) => [prs[number]].flat().at(0)
  const actions = {
    getActionsCacheList: api('getActionsCacheList', ({ ref }) => ({
      actions_caches: caches.filter((entry) => !ref || entry.ref === ref)
    })),
    listWorkflowRunsForRepo: api('listWorkflowRunsForRepo', ({ status, page = 1, per_page }) => {
      const matching = runs.filter((run) => run.status === status)
      const workflow_runs = matching.slice((page - 1) * per_page, page * per_page)
      const data = { workflow_runs, total_count: runTotal ?? matching.length }
      return { page, data, next: page * per_page < matching.length }
    }),
    getWorkflowRun: api('getWorkflowRun', ({ run_id }) => {
      const views = runViews[run_id]
      if (views?.length) {
        return views.length > 1 ? views.shift() : views[0]
      }
      return runs.find((run) => run.id === run_id)
    }),
    cancelWorkflowRun: api('cancelWorkflowRun', ({ run_id }) => {
      const run = runs.find((candidate) => candidate.id === run_id)
      if (run) {
        run.status = 'completed'
      }
      return {}
    }),
    deleteActionsCacheById: api('deleteActionsCacheById', ({ cache_id }) => {
      caches.splice(caches.findIndex((entry) => entry.id === cache_id) >>> 0, 1)
      return {}
    })
  }
  const pulls = {
    get: api('pulls.get', ({ pull_number }) => {
      const states = prs[pull_number]
      return Array.isArray(states) ? (states.length > 1 ? states.shift() : states[0]) : states
    }),
    list: api('pulls.list', ({ head, page = 1, per_page }) => {
      const all = Object.keys(prs)
        .map(Number)
        .sort((a, b) => b - a)
        .map(current)
      if (head) {
        const owns = (pr) => `${pr?.head?.repo?.full_name.split('/')[0]}:${pr?.head?.ref}` === head
        return heads[head] ?? all.filter(owns)
      }
      const open = all.filter((pr) => pr?.state === 'open')
      const data = open.slice((page - 1) * per_page, page * per_page)
      return { page, data, next: page * per_page < open.length }
    })
  }
  const group = api('concurrencyGroup', ({ name }) =>
    name in rawGroups
      ? rawGroups[name]
      : groups[name] && { group_name: name, group_members: groups[name] }
  )
  const paginate = async (method, params, mapFn) => {
    const items = []
    for (let page = 1, more = true; more; page += 1) {
      const response = await method({ ...params, page })
      // Like Octokit, unwrap namespaced lists and keep total_count on the item array.
      const raw = response.data
      const list = Array.isArray(raw) ? raw : (raw.actions_caches ?? raw.workflow_runs)
      const data = Object.assign([...list], { total_count: raw.total_count })
      let stop = false
      const chunk = mapFn ? mapFn({ ...response, data }, () => (stop = true)) : data
      items.push(...chunk)
      more = Boolean(response.next) && !stop
    }
    return items
  }
  const repos = { get: api('repos.get', () => repository) }
  const github = {
    rest: { actions, pulls, repos },
    request: (_route, params) => group(params),
    paginate
  }
  return { github, calls, named: (name) => calls.filter((call) => call.name === name) }
}

export function fakeCore() {
  const lines = { info: [], warning: [], error: [], setFailed: [] }
  const log = Object.keys(lines).map((level) => [level, (line) => lines[level].push(line)])
  return { lines, ...Object.fromEntries(log) }
}

export async function sweep(fake, options = {}) {
  const core = fakeCore()
  const summary = await cleanObsoletePrWork({
    github: fake.github,
    core,
    owner: 'o',
    repo: 'r',
    repoId: REPO_ID,
    now: 0,
    ...options
  })
  return { summary, core }
}

// Evaluates a workflow `${{ }}` template against an event context, covering the expression subset the
// target workflows' concurrency groups use: string literals, context paths, ==, !=, !, &&, ||, () and
// format(). Anything else throws, so a new construct cannot silently evaluate to the wrong group.
export function evaluateTemplate(template, context) {
  return template.replace(/\$\{\{([\s\S]*?)\}\}/g, (_, source) =>
    String(evaluateExpression(source, context) ?? '')
  )
}

function evaluateExpression(source, context) {
  const tokens = source.match(/'(?:[^']|'')*'|[A-Za-z_][\w.-]*|==|!=|&&|\|\||\S/g) ?? []
  let index = 0
  const take = (expected) => {
    const token = tokens[index++]
    if (expected !== undefined && token !== expected) {
      throw new Error(`Expected ${expected} in ${source}`)
    }
    return token
  }
  const call = () => {
    take('(')
    const args = [or()]
    while (tokens[index] === ',') {
      take(',')
      args.push(or())
    }
    take(')')
    return String(args[0]).replace(/\{(\d+)\}/g, (_, n) => String(args[Number(n) + 1]))
  }
  const primary = () => {
    const token = take() ?? ''
    if (token === '(') {
      const value = or()
      take(')')
      return value
    }
    if (token === '!') {
      return !primary()
    }
    if (token.startsWith("'")) {
      return token.slice(1, -1).replaceAll("''", "'")
    }
    if (token === 'format') {
      return call()
    }
    if (/^[A-Za-z_]/.test(token)) {
      return token.split('.').reduce((value, key) => value?.[key], context)
    }
    throw new Error(`Unsupported token ${token} in ${source}`)
  }
  const comparison = () => {
    let value = primary()
    while (tokens[index] === '==' || tokens[index] === '!=') {
      const equal = take() === '=='
      value = (value === primary()) === equal
    }
    return value
  }
  const and = () => {
    let value = comparison()
    while (tokens[index] === '&&') {
      take()
      const right = comparison()
      value = value ? right : value
    }
    return value
  }
  const or = () => {
    let value = and()
    while (tokens[index] === '||') {
      take()
      const right = and()
      value = value || right
    }
    return value
  }
  const value = or()
  if (index !== tokens.length) {
    throw new Error(`Unexpected ${tokens[index]} in ${source}`)
  }
  return value
}
