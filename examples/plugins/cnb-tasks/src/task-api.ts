import { normalizeRepo, Notice, PAGE_SIZE } from './cnb.ts'

type Person = { username?: string }
type PullRef = { ref?: string; sha?: string }
type Summary = {
  number: string
  title: string
  state: string
  body?: string
  author?: Person
  updated_at?: string
  is_merged?: boolean
  labels?: Record<string, string>[]
  assignees?: Record<string, string>[]
  head?: PullRef
  base?: PullRef
  mergeable_state?: string
  blocked_on?: string
  reviewers?: { user?: Person; review_state?: string }[]
}
export type NativeQuery = {
  mode: string
  repo: string
  kind: string
  number?: string
  reviewId?: string
  section?: string
  page: number
  state: string
  search?: string
  action: string
  fields?: Record<string, string>
  pendingId?: string
  stamp?: string
  requestId: string
}
export class Rejected extends Notice {}
export function check(value: unknown, message: string): asserts value {
  if (!value) {
    throw new Notice(message)
  }
}
const text = (value: unknown) => (typeof value === 'string' ? value : '')
const names = (rows: Record<string, string>[] | undefined, key: string) =>
  (rows ?? [])
    .map((row) => text(row[key]))
    .filter(Boolean)
    .join(', ')
const join = (...parts: unknown[]) => parts.filter(Boolean).join(' · ')
export function taskRow(row: Summary) {
  check(
    /^[1-9]\d{0,19}$/.test(row.number) &&
      typeof row.title === 'string' &&
      typeof row.state === 'string',
    'CNB 事项格式异常。'
  )
  return {
    number: String(row.number),
    title: row.title,
    state: row.is_merged ? 'merged' : row.state,
    body: text(row.body),
    author: text(row.author?.username),
    updated: text(row.updated_at),
    labels: names(row.labels, 'name'),
    assignees: names(row.assignees, 'username'),
    head: text(row.head?.ref),
    base: text(row.base?.ref),
    sha: text(row.head?.sha),
    merge: join(row.mergeable_state, row.blocked_on),
    reviewers: (row.reviewers ?? []).map((r) => join(r.user?.username, r.review_state)).join(', ')
  }
}
export async function callCnb(
  path: string,
  token: string | null,
  signal: AbortSignal,
  scope: string,
  method = 'GET',
  body?: object
) {
  let res: Response
  try {
    res = await fetch(`https://api.cnb.cool/${path}`, {
      method,
      redirect: 'error',
      credentials: 'omit',
      headers: {
        Accept: 'application/vnd.cnb.api+json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {})
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)])
    })
  } catch {
    throw new Notice('CNB 连接中断。请刷新并核对结果。')
  }
  if (!res.ok) {
    const msg = `CNB HTTP ${res.status} · ${scope} · 请核对仓库、角色和令牌权限。`
    if ([400, 401, 403, 404, 405, 409, 422, 429].includes(res.status)) {
      throw new Rejected(msg)
    }
    throw new Notice(msg)
  }
  const raw = await res.text()
  return raw ? JSON.parse(raw) : null
}
export function itemPath(repo: string, kind: string, number?: string) {
  check(['issues', 'pulls'].includes(kind), '无效的事项类型。')
  check(!number || /^[1-9]\d{0,19}$/.test(number), '无效的编号。')
  return `${normalizeRepo(repo).split('/').map(encodeURIComponent).join('/')}/-/${kind}${number ? `/${number}` : ''}`
}
export async function readTasks(q: NativeQuery, token: string | null, signal: AbortSignal) {
  const path = itemPath(q.repo, q.kind, q.number)
  const scope = q.kind === 'issues' ? 'repo-issue:r' : 'repo-pr:r'
  check(Number.isSafeInteger(q.page) && q.page >= 1, '无效的页码。')
  const paging = new URLSearchParams({ page: String(q.page), page_size: String(PAGE_SIZE) })
  const get = (suffix: string, permission = scope) =>
    callCnb(path + suffix, token, signal, permission)
  if (q.section === 'list') {
    check(!q.number && ['open', 'closed', 'all'].includes(q.state), '无效的筛选。')
    if (q.kind === 'pulls' || q.state !== 'all') {
      paging.set('state', q.state)
    }
    if (q.search) {
      paging.set(q.kind === 'issues' ? 'keyword' : 'base_ref', q.search)
    }
    const rows = await get(`?${paging}`)
    return {
      rows: rows.map((r: Summary) => taskRow({ ...r, body: '' })),
      more: rows.length === PAGE_SIZE
    }
  }
  check(q.number, '缺少编号。')
  if (q.section === 'detail') {
    return { rows: [taskRow(await get(''))] }
  }
  if (q.section === 'comments' || q.section === 'reviews') {
    check(q.section === 'comments' || q.kind === 'pulls', '无效的评审类型。')
    const rows = await get(`/${q.section}?${paging}`, 'repo-notes:r')
    return {
      entries: rows.map(
        (r: {
          id?: string
          author?: Person
          state?: string
          created_at?: string
          body?: string
        }) => ({
          id: text(r.id),
          title: join(r.author?.username, r.state, r.created_at),
          body: text(r.body)
        })
      ),
      more: rows.length === PAGE_SIZE
    }
  }
  check(q.kind === 'pulls', '此操作需要合并请求。')
  if (q.section === 'reviewComments') {
    check(q.reviewId && /^[1-9]\d{0,19}$/.test(q.reviewId), '无效的评审编号。')
    const rows = await get(`/reviews/${q.reviewId}/comments?${paging}`, 'repo-notes:r')
    return {
      entries: rows.map(
        (r: {
          id?: string
          path?: string
          start_line?: number
          start_side?: string
          author?: Person
          body?: string
        }) => ({
          id: text(r.id),
          title: join(r.path, r.start_line, r.start_side, r.author?.username),
          body: text(r.body)
        })
      ),
      more: rows.length === PAGE_SIZE
    }
  }
  if (q.section === 'commits') {
    const rows = await get(`/commits?${paging}`)
    return {
      entries: rows.map((r: { author?: Person; sha?: string; commit?: { message?: string } }) => ({
        title: join(r.sha, r.author?.username),
        body: text(r.commit?.message)
      })),
      more: rows.length === PAGE_SIZE
    }
  }
  if (q.section === 'files') {
    const rows = await get('/files')
    const offset = (q.page - 1) * PAGE_SIZE
    return {
      entries: rows
        .slice(offset, offset + PAGE_SIZE)
        .map(
          (r: {
            filename: string
            status: string
            additions: number
            deletions: number
            patch?: string
          }) => ({
            path: r.filename,
            title: join(r.filename, r.status, `+${r.additions} −${r.deletions}`),
            body: r.patch
              ? r.patch.length > 8000
                ? `${r.patch.slice(0, 8000)}\n…（差异预览已截断）`
                : r.patch
              : 'CNB 未返回差异'
          })
        ),
      more: offset + PAGE_SIZE < rows.length
    }
  }
  check(q.section === 'checks' || q.section === 'builds', '无效的读取操作。')
  const checks = await get('/commit-statuses')
  if (q.section === 'checks') {
    return {
      checkSummary: { state: text(checks.state), sha: text(checks.sha) },
      entries: (checks.statuses ?? []).map(
        (r: { context: string; state: string; description?: string; target_url?: string }) => {
          const description = text(r.description)
          const duration = description.match(/\[([\d.]+\s*(?:ms|s|min|m|h))\]$/i)?.[1]
          return {
            title: text(r.context),
            state: text(r.state),
            duration,
            body: description,
            logUrl: text(r.target_url)
          }
        }
      )
    }
  }
  check(/^[a-f\d]{7,64}$/i.test(checks.sha), 'CNB 未返回检查关联的提交。')
  paging.set('sha', checks.sha)
  const logs = await callCnb(
    `${path.split('/-/')[0]}/-/build/logs?${paging}`,
    token,
    signal,
    'repo-cnb-history:r'
  )
  return {
    entries: logs.data
      .filter((r: { sha: string }) => r.sha === checks.sha)
      .map(
        (r: {
          sn: string
          title: string
          sha: string
          event: string
          status: string
          createTime?: string
          duration: number
          pipelines?: { id: string; status: string; duration: number }[]
        }) => ({
          title: join(r.sn, r.title, r.status),
          body: [
            join(r.sha, r.event, r.createTime, `${r.duration} ms`),
            ...(r.pipelines ?? []).map((p) => join(p.id, p.status, `${p.duration} ms`))
          ].join('\n')
        })
      ),
    more: logs.data.length === PAGE_SIZE
  }
}
