// Shared GitHub and Actions core doubles for the obsolete PR work tests.
import { cleanObsoletePrWork } from '../../../../.github/scripts/clean-obsolete-pr-work.mjs'

export const REPO_ID = 42
export const SAME_REPO = Object.freeze({ full_name: 'o/r' })
export const OLD_SHA = 'a'.repeat(40)
export const NEW_SHA = 'b'.repeat(40)
export const MUTATIONS = new Set(['cancelWorkflowRun', 'deleteActionsCacheById'])

export const httpError = (status) => Object.assign(new Error(`HTTP ${status}`), { status })

export function openPr(
  number,
  { sha = NEW_SHA, ref = `branch-${number}`, repo = 'o/r', base = 'o/r' } = {}
) {
  const head = { sha, ref, repo: { full_name: repo } }
  const pr = { number, state: 'open', merged_at: null, closed_at: null, head }
  return { ...pr, base: { repo: { full_name: base } } }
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
  const pull_requests = [{ number, base: { repo: { id: REPO_ID } } }]
  const created_at = '2026-12-05T09:00:00Z'
  return { ...job, ...head, created_at, repository: { id: REPO_ID }, pull_requests, ...overrides }
}

export const cache = (id, ref) => ({ id, ref, key: `key-${id}`, size_in_bytes: 10 })

// A GitHub client double: every call is recorded; a failure hook or a missing record throws an HTTP error.
// prs[n] may be a list of states served in order (the last one repeats); heads answers pulls.list({ head }),
// rawGroups returns a concurrency-group body verbatim, and deleted caches leave the shared caches array.
export function fakeGithub(world = {}) {
  const { prs = {}, caches = [], runs = [], groups = {}, rawGroups = {}, heads = {} } = world
  const { failures = {} } = world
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
    listWorkflowRunsForRepo: api('listWorkflowRunsForRepo', ({ status }) => ({
      workflow_runs: runs.filter((run) => run.status === status)
    })),
    getWorkflowRun: api('getWorkflowRun', ({ run_id }) => runs.find((run) => run.id === run_id)),
    cancelWorkflowRun: api('cancelWorkflowRun', () => ({})),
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
      if (head) {
        return heads[head] ?? []
      }
      const open = Object.keys(prs)
        .map(Number)
        .sort((a, b) => b - a)
        .map(current)
        .filter((pr) => pr?.state === 'open')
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
      const { data } = response
      let stop = false
      const chunk = mapFn
        ? mapFn(response, () => (stop = true))
        : (data.actions_caches ?? data.workflow_runs ?? data)
      items.push(...chunk)
      more = Boolean(response.next) && !stop
    }
    return items
  }
  const github = { rest: { actions, pulls }, request: (_route, params) => group(params), paginate }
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
    now: 0,
    ...options
  })
  return { summary, core }
}
