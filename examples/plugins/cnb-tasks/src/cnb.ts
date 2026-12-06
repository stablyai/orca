import type { Filter, Issue, Page } from './protocol.ts'

// Only explicit, plugin-authored messages cross the panel boundary.
export class Notice extends Error {}
export const PAGE_SIZE = 20
export function normalizeRepo(raw: string): string {
  const invalid = () => new Notice('请输入组织/仓库或 https://cnb.cool/ 下的仓库地址。')
  if (typeof raw !== 'string' || raw.length > 500) {
    throw invalid()
  }
  const path = raw
    .trim()
    .replace(/^https:\/\/cnb\.cool\//i, '')
    .replace(/\/$/, '')
    .replace(/\.git$/, '')
  const parts = path.split('/')
  if (
    parts.length < 2 ||
    parts.some((p) => !/^[\p{L}\p{N}_.-]+$/u.test(p) || ['.', '..', '-'].includes(p))
  ) {
    throw invalid()
  }
  return parts.join('/')
}
export function issueURL(repo: string, number: string): string {
  if (typeof number !== 'string' || !/^[1-9]\d{0,19}$/.test(number)) {
    throw new Notice('Issue 编号无效。')
  }
  return `https://cnb.cool/${normalizeRepo(repo).split('/').map(encodeURIComponent).join('/')}/-/issues/${number}`
}
export async function readIssues(
  repo: string,
  filter: Filter,
  page: number,
  token: string | null,
  signal: AbortSignal,
  request: typeof fetch = fetch
): Promise<Page> {
  const path = normalizeRepo(repo).split('/').map(encodeURIComponent).join('/')
  if (!['open', 'closed', 'all'].includes(filter) || !Number.isSafeInteger(page) || page < 1) {
    throw new Notice('筛选或页码无效。')
  }
  const url = new URL(`https://api.cnb.cool/${path}/-/issues`)
  url.searchParams.set('page', String(page))
  url.searchParams.set('page_size', String(PAGE_SIZE))
  if (filter !== 'all') {
    url.searchParams.set('state', filter)
  }
  const headers: Record<string, string> = {
    Accept: 'application/vnd.cnb.api+json'
  }
  if (token) {
    headers.Authorization = `Bearer ${token}`
  }
  let response: Response
  try {
    response = await request(url, {
      method: 'GET',
      headers,
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)])
    })
  } catch {
    throw new Notice('CNB 请求未完成。请检查网络或重定向，然后手动刷新。')
  }
  if (!response.ok) {
    const advice: Record<number, string> = {
      401: '请在配置中保存有效的 CNB 访问令牌。',
      403: '请检查令牌的 repo-issue:r 权限和授权仓库。',
      404: '请核对仓库路径和访问权限。',
      429: '请求过于频繁，请稍后刷新。'
    }
    throw new Notice(
      `CNB HTTP ${response.status}。${advice[response.status] ?? '请稍后手动刷新。'}`
    )
  }
  try {
    const rows: unknown = await response.json()
    if (!Array.isArray(rows) || rows.length > PAGE_SIZE) {
      throw new Error('Unexpected CNB or workspace response')
    }
    const issues: Issue[] = rows.map((row) => {
      if (!row || typeof row.title !== 'string' || !['open', 'closed'].includes(row.state)) {
        throw new Error('Unexpected CNB or workspace response')
      }
      return {
        number: row.number,
        title: row.title.slice(0, 255),
        state: row.state,
        url: issueURL(repo, row.number)
      }
    })
    return { issues, more: rows.length === PAGE_SIZE }
  } catch {
    throw new Notice('CNB 返回了无法读取的 Issue 列表。')
  }
}
