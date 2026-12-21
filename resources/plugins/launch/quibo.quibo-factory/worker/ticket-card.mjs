// The `body` JSON is written by the engine; every field here is optional and unknown shapes are dropped.
const GITHUB_PR = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/(\d+)/

export const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)
export const text = (value) => (typeof value === 'string' ? value.trim() : '')
const count = (value) => (Number.isFinite(value) && value >= 0 ? value : null)

export function pullRequest(entry) {
  if (!isRecord(entry)) {
    const value = text(entry)
    const url = GITHUB_PR.exec(value)
    if (url) {
      return { label: `PR #${url[1]}`, href: url[0] }
    }
    const short = /#(\d+)/.exec(value)
    return short ? { label: `PR #${short[1]}`, href: null } : null
  }
  const url = /^https:\/\/[^\s]+$/.exec(text(entry.url))?.[0] ?? null
  const number = /^#?(\d+)$/.exec(String(entry.number ?? ''))?.[1] ?? GITHUB_PR.exec(url ?? '')?.[1]
  // A bare repo name does not say which organization, so no link is guessed from it.
  const repo = /^[\w.-]+\/[\w.-]+$/.exec(text(entry.repo))?.[0]
  if (!number) {
    return url ? { label: 'PR', href: url } : null
  }
  const href = url ?? (repo ? `https://github.com/${repo}/pull/${number}` : null)
  return { label: `PR #${number}`, href }
}

const oneOf = (value, allowed) => (allowed.includes(text(value)) ? text(value) : null)

const prState = (entry) => (isRecord(entry) ? text(entry.status) || text(entry.state) : '').toLowerCase()

/** Falls back to the PR entries' own state when the engine writes no top-level ci/review/merged. */
export function pipelineState(body, entries) {
  const states = entries.map(prState)
  const any = (pattern) => states.some((state) => pattern.test(state))
  const ci = oneOf(body.ci, ['passing', 'failing', 'pending'])
  const review = oneOf(body.review, ['approved', 'changes', 'pending'])
  return {
    ci:
      ci ??
      (any(/fail|red|error/) ? 'failing' : any(/pass|green|success/) ? 'passing' : any(/pending|running|queued/) ? 'pending' : null),
    review:
      review ??
      (any(/changes|rejected/) ? 'changes' : any(/approved/) ? 'approved' : any(/review|waiting/) ? 'pending' : null),
    merged: body.merged === true || entries.some((entry) => isRecord(entry) && entry.merged === true) || any(/merged/)
  }
}

function usageLabel(body) {
  const tokens = count(body.tokens)
  const cost = count(body.costUsd)
  const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 })
  return [
    tokens === null ? '' : `${compact.format(tokens)} tokens`,
    cost === null ? '' : `$${cost.toFixed(2)}`
  ]
    .filter(Boolean)
    .join(' · ')
}

function waitsFor(body, waiters) {
  const waits = Array.isArray(body.waitsOn) ? body.waitsOn : []
  return waits.some((wait) => waiters.has(text(isRecord(wait) ? wait.who : wait).toLowerCase()))
}

/** Reads the status filter settings; the ID pattern is literal apart from `*`. */
export function createStatusRules({ waiters, canaryPattern, autoCloseWorkflows = '' }) {
  const names = waiters.split(',').map((name) => name.trim().toLowerCase())
  const escaped = canaryPattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*')
  return {
    waiters: new Set(names.filter(Boolean)),
    autoClose: new Set(
      autoCloseWorkflows.split(',').map((name) => name.trim().toLowerCase()).filter(Boolean)
    ),
    canary: canaryPattern ? new RegExp(`^${escaped}$`, 'i') : null
  }
}

export function toTicketCard(row, rules) {
  const body = isRecord(row.body) ? row.body : {}
  const prs = (Array.isArray(body.prs) ? body.prs : []).map(pullRequest).filter(Boolean)
  return {
    id: row.id,
    title: row.title ?? '',
    phase: row.phase ?? '',
    workflow: text(row.flow),
    // Unconfigured means unknown, so no close rule is claimed.
    autoClose:
      rules.autoClose.size && text(row.flow)
        ? rules.autoClose.has(text(row.flow).toLowerCase())
        : null,
    worker: text(body.worker) || text(body.assignee) || text(body.owner),
    reason: text(body.reason),
    pr: prs[0] ?? null,
    morePrs: Math.max(0, prs.length - 1),
    usage: usageLabel(body),
    needsHuman:
      (Array.isArray(body.humanGates) && body.humanGates.length > 0) ||
      waitsFor(body, rules.waiters),
    canary: rules.canary?.test(row.id) ?? false,
    syncConflict: body.syncConflict === true,
    ...pipelineState(body, Array.isArray(body.prs) ? body.prs : [])
  }
}
