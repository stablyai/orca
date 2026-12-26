/**
 * F-724 第 2 轮：树形画布顶部的「宿主活跃会话」只读带。
 *
 * 数据只有快照的可选字段 `hostSessions`（第 1 轮 worker 投影，本模块不新增任何请求面）。
 * 独立成模块而不是堆进 board.tsx / board-tree-dom.ts：分组与陈旧判据是这条带唯一会静默出错的
 * 一段（把舰队自己派发的会话念成「未纳管」＝误伤，吞行＝用户看不见正在找的东西）。
 *
 * 呈现口径（PRD §2.4 + §7 两条修正）：
 * - 分组只改标签，不改判重：`branch` 以 `fleet-agent/` 开头 → 「舰队已派发（无会话锚点）」，
 *   其余才是「未纳管会话」。两条分组都摆，一行都不丢。
 * - 每行显示 `updatedAt`，明显陈旧的加可见标记；陈旧只标记，不过滤、不改判重。
 * - 完整 `sessionId` 只进 title 属性（与抽屉锚点同一保密口径），行不可点、不建单、不派发、
 *   不改状态，只留一个复制按钮。
 */

import { el } from './board-tree-dom-layout'
import type { HostSessionItem, HostSessions } from './board-tree-dom-types'

/** 舰队派发工作树的分支前缀：命中它说明这条会话是舰队自己起的，只是没留下 sessionId 锚点。 */
export const FLEET_BRANCH_PREFIX = 'fleet-agent/'

/** 宿主 running 会长期挂着（真机取证见过 6 天前那条），超过这个时长在面板侧标陈旧。 */
export const HOST_SESSION_STALE_MS = 24 * 60 * 60 * 1000

/** 分组标签（面板文案，不参与任何判定）。 */
export const HOST_SESSION_GROUP_LABELS = Object.freeze({
  unmanaged: '未纳管会话',
  dispatched: '舰队已派发（无会话锚点）'
})

/** 三态里的「读到了」：只有 hostSessions 带 items 数组才算。缺省 / 形状不对 → null，绝不退化成 []。 */
export function readHostSessions(snapshot: unknown): HostSessions | null {
  const field = (snapshot as { hostSessions?: HostSessions } | null | undefined)?.hostSessions
  if (!Array.isArray(field?.items)) {return null}
  return {
    items: field.items.filter((item) => item !== null && typeof item === 'object'),
    truncated: field.truncated === true
  }
}

/**
 * 按分支前缀分组。**不吞行**：每条都落进两组之一——拿不到 branch 的按「未纳管」念，
 * 宁可多显示一条，也不把可能是舰队派发的会话藏起来。
 */
export function hostSessionGroupsOf(items: readonly HostSessionItem[]): {
  unmanaged: HostSessionItem[]
  dispatched: HostSessionItem[]
} {
  const unmanaged: HostSessionItem[] = []
  const dispatched: HostSessionItem[] = []
  for (const item of items) {
    if (typeof item?.branch === 'string' && item.branch.startsWith(FLEET_BRANCH_PREFIX)) {
      dispatched.push(item)
    } else {
      unmanaged.push(item)
    }
  }
  return { unmanaged, dispatched }
}

function ageText(ms: number): string {
  const minutes = Math.floor(ms / 60000)
  if (minutes < 60) {return `${String(Math.max(minutes, 0))} 分钟前`}
  const hours = Math.floor(minutes / 60)
  if (hours < 24) {return `${String(hours)} 小时前`}
  return `${String(Math.floor(hours / 24))} 天前`
}

/** 本地 `MM-DD HH:mm`（与抽屉 eventTimeText 同一套本地时区口径）。 */
function clockText(date: Date): string {
  const mm = String(date.getMonth() + 1).padStart(2, '0')
  const dd = String(date.getDate()).padStart(2, '0')
  const hh = String(date.getHours()).padStart(2, '0')
  const mi = String(date.getMinutes()).padStart(2, '0')
  return `${mm}-${dd} ${hh}:${mi}`
}

/**
 * updatedAt 的读数。宿主没给 / 给的是脏值 → 「时间未知」且**不**标陈旧：那是无从得知，
 * 不是「很久没动」（同 D39 三态纪律）。
 */
export function hostSessionTimeView(
  updatedAt: string | null,
  nowMs: number
): { text: string; age: string | null; stale: boolean } {
  const ms = updatedAt === null ? Number.NaN : Date.parse(updatedAt)
  if (!Number.isFinite(ms) || ms < 0) {return { text: '时间未知', age: null, stale: false }}
  const delta = nowMs - ms
  const date = new Date(ms)
  if (delta < 0) {return { text: clockText(date), age: null, stale: false }}
  return { text: clockText(date), age: ageText(delta), stale: delta >= HOST_SESSION_STALE_MS }
}

/**
 * 脚注那一段：读到了才加；缺省时返回空串（一字不加，不许冒充「未纳管 0」）。
 * §7：舰队自己派发、只是没留 sessionId 锚点的那几条不许算进「未纳管」，分开念。
 */
export function hostSessionsFootNote(hostSessions: HostSessions | null): string {
  if (hostSessions === null) {return ''}
  const { unmanaged, dispatched } = hostSessionGroupsOf(hostSessions.items)
  const text = ` · 未纳管 ${String(unmanaged.length)} 个会话`
  return dispatched.length === 0
    ? text
    : `${text} · 舰队已派发无锚点 ${String(dispatched.length)} 个`
}

/** 剪贴板：与 board.tsx 回收路径同一行为——没通道或被拒都给行内回退文案，不静默。 */
async function copySessionId(sessionId: string, button: HTMLElement): Promise<void> {
  try {
    if (typeof navigator === 'undefined' || typeof navigator.clipboard?.writeText !== 'function') {
      throw new Error('clipboard-unavailable')
    }
    await navigator.clipboard.writeText(sessionId)
    button.textContent = '已复制'
  } catch {
    button.textContent = '复制失败'
  }
  setTimeout(() => {
    if (button.isConnected) {button.textContent = '复制 id'}
  }, 1600)
}

const SCOPE_NOTE =
  '只列本机 local 宿主上仍在 running、舰队又没有 sessionId 锚点对应的会话；SSH / WSL / 配对宿主' +
  '的会话永远不在其中，别当成「全机只有这几个」。数据来自快照字段 hostSessions，本带只读。'

function buildRow(item: HostSessionItem, fallbackKey: string, nowMs: number): HTMLElement {
  const time = hostSessionTimeView(item.updatedAt ?? null, nowMs)
  const sessionId = typeof item.sessionId === 'string' ? item.sessionId : ''
  const key = sessionId === '' ? fallbackKey : sessionId
  const row = el('div', `tree-hs-row${time.stale ? ' stale' : ''}`)
  row.setAttribute('data-testid', `host-sessions-row-${key}`)

  const title = el('span', 'tree-hs-title')
  title.textContent = item.title ?? '（无标题会话）'
  title.setAttribute('title', sessionId === '' ? '宿主没给会话 id' : `完整 sessionId：${sessionId}`)

  const agent = el('span', 'tree-hs-meta')
  agent.textContent = item.agent ?? '—'
  const branch = el('span', 'tree-hs-meta tree-hs-branch')
  branch.textContent = item.branch ?? '—'

  const clock = el('span', 'tree-hs-time')
  clock.textContent = time.age === null ? time.text : `${time.text} · ${time.age}`
  clock.setAttribute('title', `宿主 updatedAt：${item.updatedAt ?? '无'}`)

  row.append(title, agent, branch, clock)

  if (time.stale) {
    const stale = el('span', 'tree-hs-stale')
    stale.setAttribute('data-testid', `host-sessions-stale-${key}`)
    stale.textContent = '陈旧'
    stale.setAttribute(
      'title',
      `宿主仍报 running，但这条已 ${time.age ?? ''} 没更新（只标记，不过滤）`
    )
    row.appendChild(stale)
  }

  if (sessionId !== '') {
    const copy = el('button', 'tree-hs-copy')
    copy.setAttribute('type', 'button')
    copy.setAttribute('data-testid', `host-sessions-copy-${key}`)
    copy.setAttribute('aria-label', `复制会话 id ${sessionId}`)
    copy.textContent = '复制 id'
    // 舞台靠 mousedown 平移，点复制不该顺带把画布拖走。
    copy.addEventListener('mousedown', (event) => event.stopPropagation())
    copy.addEventListener('click', () => void copySessionId(sessionId, copy))
    row.appendChild(copy)
  }
  return row
}

function buildGroup(
  kind: keyof typeof HOST_SESSION_GROUP_LABELS,
  items: HostSessionItem[],
  offset: number,
  nowMs: number
): HTMLElement | null {
  if (items.length === 0) {return null}
  const group = el('div', `tree-hs-group tree-hs-group-${kind}`)
  const label = el('div', 'tree-hs-glabel')
  label.setAttribute('data-testid', `host-sessions-group-${kind}`)
  label.textContent = `${HOST_SESSION_GROUP_LABELS[kind]} ${String(items.length)}`
  group.appendChild(label)
  items.forEach((item, i) => group.appendChild(buildRow(item, String(offset + i), nowMs)))
  return group
}

/**
 * 带本体。字段整体缺省（没读到）或 `items: []`（确实没有）→ null＝不出带。
 * @param hostSessions readHostSessions 的读数
 * @param nowMs 陈旧判定的「现在」（测试注入；面板走默认 Date.now()）
 */
export function buildHostSessionBand(
  hostSessions: HostSessions | null,
  nowMs: number = Date.now()
): HTMLElement | null {
  if (hostSessions === null || hostSessions.items.length === 0) {return null}
  const { unmanaged, dispatched } = hostSessionGroupsOf(hostSessions.items)

  const band = el('div', 'tree-hs')
  band.setAttribute('data-testid', 'host-sessions')
  band.setAttribute('title', SCOPE_NOTE)

  const head = el('div', 'tree-hs-head')
  head.setAttribute('data-testid', 'host-sessions-head')
  const kicker = el('span', 'tree-hs-kicker')
  kicker.textContent = '宿主活跃会话'
  const count = el('b', 'tree-hs-count')
  count.setAttribute('data-testid', 'host-sessions-count')
  count.textContent = String(hostSessions.items.length)
  const scope = el('span', 'tree-hs-scope')
  scope.textContent = '仅本机 local 宿主 · 只读'
  head.append(kicker, count, scope)
  band.appendChild(head)

  const groups = [
    buildGroup('unmanaged', unmanaged, 0, nowMs),
    buildGroup('dispatched', dispatched, unmanaged.length, nowMs)
  ]
  groups.forEach((group) => {
    if (group !== null) {band.appendChild(group)}
  })

  if (hostSessions.truncated) {
    const more = el('div', 'tree-hs-more')
    more.setAttribute('data-testid', 'host-sessions-truncated')
    more.textContent = '已截断：只列最近更新的那些条'
    band.appendChild(more)
  }
  return band
}

/** 舞台挂载点：只建一次，快照推送只换内容（与 legend 同一处理，不重建节点）。 */
export function mountHostSessionBand(host: HTMLElement): (snapshot: unknown) => void {
  return (snapshot) => {
    const band = buildHostSessionBand(readHostSessions(snapshot))
    if (band === null) {
      host.replaceChildren()
      return
    }
    host.replaceChildren(band)
  }
}
