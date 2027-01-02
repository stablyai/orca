/**
 * F-726 第 2 轮 §2.1：抽屉「轮次」区里那块 run 级决策链的渲染，从 editor/board.tsx 的
 * mountBoard 闭包里逐字搬出来（逐字证明见 board-run-chain.test.ts 的 sha256 断言）。
 *
 * buildWhyRow / eventTimeText / SESSION_AUDIT_KINDS / WhyViewState 是**跟着搬**而不是顺手清理：
 * 无状态闸不许本模块 import './board'，而这四处正是 buildRunChainBlock 的既有模块级依赖，
 * 留在 board.tsx 里就搬不过来。board.tsx 反过来 import 它们，SESSION_AUDIT_KINDS 仍在
 * board.tsx re-export（外部消费点 board-session.test.tsx 的 `from './board'` 一字不动）。
 *
 * F-718 口径：本模块只有「接参数 → 返回 DOM」。链的三态与在途序号（runChain / runChainSeq /
 * fetchRunChain / toggleRunChain）全留在 board.tsx 的 mount 闭包里，这里不持有任何状态。
 *
 * F-726 第 5 轮 §2.1：轮次归并族（RUN_WINDOW_EVENTS / RunSessionState / RunGroup /
 * RUN_SESSION_TEXT / runGroupsOf / shortSessionId / buildRunAnchorRow）从 board.tsx 的 0-indent
 * 层逐字并入这里——本模块管的就是抽屉里的轮次与决策链，runGroupsOf 是轮次归并的口径本体。
 * RUN_WINDOW_EVENTS 与 runGroupsOf 仍在 board.tsx re-export（外部消费点 board-run.test.tsx /
 * board-session.test.tsx 的 `from './board'` 一字不动），照的也是 SESSION_AUDIT_KINDS 那条先例。
 */
import { el, withTestId } from './board-tree-dom-layout'

/** fleet.why 决策链响应在抽屉里的三态（F-602）；条目字段全部宽松校验，缺省留空。 */
export type WhyViewState =
  | { phase: 'loading' }
  | { phase: 'error'; message: string }
  | {
      phase: 'ready'
      chain: { at?: unknown; kind?: unknown; source?: unknown; text?: unknown }[]
    }

/**
 * 会话失效的两类审计 kind（S5b 的锚点失效证据，只出现在点开后的 run 链里）。
 * 常量本体在 worker/host/orca-runner.mjs（`SESSION_LOST_AUDIT_KIND` / `SESSION_DISPLACED_AUDIT_KIND`），
 * frame 不能 import worker 模块（见文件头），所以这里抄字面量，对拍由 board-session.test.tsx 钉死。
 * 只用来**数条**：审计正文（`auditChainText` 兜底成紧凑 JSON，带 oldSessionId / paneKey）不复述、不抠锚点。
 */
export const SESSION_AUDIT_KINDS: readonly string[] = Object.freeze([
  'resume.session_lost',
  'session.displaced'
])

/** ISO 时间 → 本地 HH:mm；解析不了（缺省/非法）返回空串，调用方整列省略。 */
export function eventTimeText(at: unknown): string {
  if (typeof at !== 'string' || at === '') {return ''}
  const date = new Date(at)
  if (Number.isNaN(date.getTime())) {return ''}
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
}

/**
 * why 决策链单行（F-602）：时间（HH:mm）+ `kind：text`；kind/text 缺省或为空时各退一步
 * （text 空只剩 kind、两者都空显示 '（无内容）'）。worker 来的文本一律 textContent 防注入。
 */
export function buildWhyRow(entry: { at?: unknown; kind?: unknown; text?: unknown }): HTMLElement {
  const row = el('div', 'event')
  const timeText = eventTimeText(entry?.at)
  if (timeText !== '') {
    const time = el('span', 'event-time mono tabular')
    time.textContent = timeText
    row.appendChild(time)
  }
  const kind = typeof entry?.kind === 'string' ? entry.kind.trim() : ''
  const text = typeof entry?.text === 'string' ? entry.text.trim() : ''
  const msg = el('span', 'msg')
  if (kind === '' && text === '') {
    msg.textContent = '（无内容）'
  } else if (text === '') {
    msg.textContent = kind
  } else if (kind === '') {
    msg.textContent = text
  } else {
    msg.textContent = `${kind}：${text}`
  }
  row.appendChild(msg)
  return row
}

/**
 * 点开某一轮后画出来的链（F-707）。三态直接用抽屉既有的 WhyViewState，不另造加载态。
 *
 * 两处诚实标注：
 * - **混入的任务级审计**：带 runId 的链里 `source: 'audit'` 的条目不属于这一轮——audit 行没有 run
 *   归属，worker 按任务全量并入（见 shared/fleet-protocol.mjs 的 why 契约注释）。所以逐条挂标签 +
 *   一条图例，绝不把混入说成「这一轮发生的」。
 * - **链与事件流不是同一份账**：链按 store 原始行取，不经过板面的 20 条窗口与内容折叠，
 *   这里可能出现上面事件流没有的事件（也不拿两边条数做差当统计）。
 */
export const buildRunChainBlock = (state: {
  runId: string
  view: WhyViewState
}): HTMLDivElement => {
  const box = withTestId(el('div', 'run-chain'), 'run-chain')
  const head = el('div', 'run-chain-head')
  head.textContent = `轮 ${state.runId} 的决策链`
  box.appendChild(head)
  const caveat = withTestId(el('div', 'run-note'), 'run-chain-note')
  caveat.textContent =
    '这条链按 store 的原始记录取，不经过板面的事件窗口与内容折叠，可能出现上面事件流里没有的事件。'
  box.appendChild(caveat)
  const view = state.view
  const auditCount =
    view.phase === 'ready' ? view.chain.filter((entry) => entry?.source === 'audit').length : 0
  if (auditCount > 0) {
    const legend = withTestId(el('div', 'run-note ungroupable'), 'run-audit-note')
    legend.textContent =
      `含任务级审计：下面 ${auditCount} 条标「任务级审计」的条目不属于这一轮——` +
      'audit 行没有 run 归属，worker 按任务全量并入。'
    box.appendChild(legend)
  }
  // S5b：会话失效的两种审计只落 audit 表（worker/host/orca-runner.mjs 的 SESSION_LOST_AUDIT_KIND /
  // SESSION_DISPLACED_AUDIT_KIND），events 里没有它们，所以这一条只是**链内的行级证据**：锚点一行的
  // 失效档（S5d）另有其来源（launched 行自带的 sessionLost 列），两边不互相改写、也不是替代关系。
  const lostAudits =
    view.phase === 'ready'
      ? view.chain.filter(
          (entry) => entry?.source === 'audit' && SESSION_AUDIT_KINDS.includes(entry?.kind ?? '')
        ).length
      : 0
  if (lostAudits > 0) {
    const lost = withTestId(el('div', 'run-note ungroupable'), 'run-anchor-lost')
    lost.textContent =
      `链里有 ${lostAudits} 条会话失效审计（resume.session_lost / session.displaced）：` +
      '锚点已失效（D84：续跑未接上原会话）。audit 行没有 run 归属，不能确定这属于上面哪一轮，' +
      '所以锚点那一列不据此改写。这里也不复述审计正文——它兜底成紧凑 JSON，会把 paneKey 一起抖到屏上。'
    box.appendChild(lost)
  }
  const list = el('div', 'events')
  if (view.phase === 'loading') {
    const loading = withTestId(el('div', 'event'), 'run-chain-loading')
    const msg = el('span', 'msg')
    msg.textContent = '加载中…'
    loading.appendChild(msg)
    list.appendChild(loading)
  } else if (view.phase === 'error') {
    const error = withTestId(el('div', 'event'), 'run-chain-error')
    error.setAttribute('role', 'alert')
    const msg = el('span', 'msg')
    msg.textContent = view.message
    error.appendChild(msg)
    list.appendChild(error)
  } else if (view.chain.length === 0) {
    const empty = withTestId(el('div', 'event'), 'run-chain-empty')
    const msg = el('span', 'msg')
    msg.textContent = '这一轮暂无记录'
    empty.appendChild(msg)
    list.appendChild(empty)
  } else {
    for (const entry of view.chain) {
      const row = buildWhyRow(entry)
      if (entry?.source === 'audit') {
        const tag = withTestId(el('span', 'mini reason-tag'), 'run-audit-tag')
        tag.textContent = '任务级审计'
        tag.setAttribute('title', 'audit 行没有 run 归属，按任务全量并入，不属于这一轮')
        row.appendChild(tag)
      }
      list.appendChild(row)
    }
  }
  box.appendChild(list)
  return box
}
/**
 * observer 投影进快照的事件条数上限（`worker/observer/observer.mjs` 的 `EVENT_VIEW_MAX`）。
 * frame 只能零 bare import（见文件头），所以这里抄一份，对拍由 board-run.test.tsx 钉死：
 * 改 observer 的窗口而不改这里的文案，板面就在谎报自己看了多少事件。
 */
export const RUN_WINDOW_EVENTS = 20

/** 板面对一轮的会话锚点能证实到的程度（S5b 补 F-707 的锚点那一半，S5d 把失效单独拆出来）。 */
type RunSessionState = 'anchored' | 'none' | 'lost' | 'unknown' | 'no-launch'

/** 板面能证实的一个轮次（runId + 这一轮的会话锚点；条数刻意不数，见 runGroupsOf）。 */
type RunGroup = {
  runId: string
  session: RunSessionState
  sessionId: string | null
}

/**
 * 一轮的会话锚点能说到哪一步（S5b，档位拆分见 S5d）。五档互斥，都不许互相冒充，也都不许拿
 * paneKey / terminalId / `payload.runId`（那是工作区 id，fleet-scheduler.mjs:333）冒充会话：
 * - `anchored`：这一轮至少有一条 launched 投影出了可用锚点 → 取**最新满足判据**那条（事件流新→旧，
 *   所以是首条命中）。不能取「最新一条 launched」：无头首轮那条恒 null，拿它就等于把常态读成异常。
 * - `none`：这一轮**最新**那条带列的 launched 拿不到可用锚点，而且它没被标失效。「本来就没有」是
 *   真机 346 条 launched 里 151 条的常态（无头首轮派发天生拿不到会话 id），所以这一档只说
 *   「还没有可复用的会话锚点」，绝不借失效的说法。
 * - `lost`：同一行带着 `sessionLost: true`（observer 过 D84 闸门投影出来的那一列，见
 *   worker/observer/observer.mjs 的 `eventSessionLost`）→ 锚点是**被判定失效**的，不是天生没有，
 *   必须念成失效。这一档与 `none` 全部分家；点开链之后按 audit kind 数出的那条失效说明（见
 *   buildRunChainBlock 的 run-anchor-lost）是链内行级证据，两边不是替代关系。
 * - `unknown`：这一轮的 launched 行没带 sessionId 这一列（老快照 / 裸行）→ 无从得知，不写「没有」。
 * - `no-launch`：这一轮在本窗口里没有 launched 行 → 没有可说的（别的 kind 的 sessionId 一律不算锚点）。
 */
const RUN_SESSION_TEXT: Readonly<Record<RunSessionState, string>> = Object.freeze({
  none: '这一轮还没有可复用的会话锚点（无头首轮不回流）',
  lost: '这一轮的会话锚点已失效（D84：续跑没接上原会话）',
  unknown: '这一轮没带会话锚点列，无从得知（老快照）',
  'no-launch': '这一轮在本窗口里没有 launched 记录，看不出会话锚点',
  anchored: ''
})

/**
 * 抽屉「轮次」区的数据源：从 task.events（新→旧，≤20 条，且已被 observer 的 D83 按内容折叠过）
 * 归并去重 runId，顺序随事件流即「最近出现的轮次在前」，并给每一轮算出会话锚点（见 RunSessionState）。
 *
 * 为什么这里**不数轮次总数**：看不见的有两处——窗口外的老事件、以及同一 `kind+正文` 跨两轮各发一次
 * 时被折叠掉一轮（只剩后一轮那条）。所以任何「共 N 轮」都是假账，只把看得见的轮次摆出来。
 *
 * `ungroupable` 三态互斥，且都不许伪造一个「第 1 轮」：
 * - `'no-events'`：板面连事件流都没有（老快照 / 无事件）；
 * - `'unknown'`：没有一行带 runId 这一列 → 轮次归属无从得知；
 * - `'all-null'`：每行都确认「不属于任何一轮」（列在、值全为 null）。
 * 注意只读驼峰 `event.runId`：store 出口已把库列 run_id 改名，读 snake_case 会让这里永远判成
 * 'unknown'（板面永不出轮次分组，而测试照绿）。
 *
 * `unattributed` 是**拿不到 run 归属却有可用锚点**的那些 launched（真机 346 条里有 14 条连 run_id
 * 都没有）——归不进任何一轮，但照实摆出来，不许静默丢掉。
 */
export function runGroupsOf(events: readonly FleetTaskEventView[] | undefined | null): {
  groups: RunGroup[]
  ungroupable: 'no-events' | 'unknown' | 'all-null' | null
  unattributed: string[]
} {
  const list = Array.isArray(events) ? events : []
  if (list.length === 0) {return { groups: [], ungroupable: 'no-events', unattributed: [] }}
  const groups: RunGroup[] = []
  const byRun = new Map<string, RunGroup>()
  const unattributed: string[] = []
  let columnSeen = 0
  const noteOrphan = (anchor: string | null) => {
    if (anchor !== null && !unattributed.includes(anchor)) {unattributed.push(anchor)}
  }
  for (const event of list) {
    const runId = event?.runId
    // 锚点只认 observer 投影出来的 sessionId（非 launched 行整列缺省，见 worker 的 eventSessionId），
    // 且那条投影已经过 D84 闸门——这里再判一次「非空字符串」只是为了不把空串摆上屏。
    const anchor =
      typeof event?.sessionId === 'string' && event.sessionId !== '' ? event.sessionId : null
    if (runId === undefined) {
      noteOrphan(anchor)
      continue
    }
    columnSeen += 1
    if (typeof runId !== 'string' || runId === '') {
      noteOrphan(anchor)
      continue
    }
    let group = byRun.get(runId)
    if (group === undefined) {
      group = { runId, session: 'no-launch', sessionId: null }
      byRun.set(runId, group)
      groups.push(group)
    }
    if (event.kind !== 'launched') {continue}
    if (event.sessionId === undefined) {
      if (group.session === 'no-launch') {group.session = 'unknown'}
      continue
    }
    if (group.session === 'anchored') {continue}
    if (anchor !== null) {
      group.session = 'anchored'
      group.sessionId = anchor
      continue
    }
    // 拿不到可用锚点：这一档只由**最新**那条带列的 launched 定（沿用 S5b「取最新满足判据」的优先级，
    // 不新造排序）。S5d：同一行的 sessionLost 把「D84 判它失效」从「无头首轮天生没有」里分开念。
    if (group.session === 'no-launch' || group.session === 'unknown') {
      group.session = event.sessionLost === true ? 'lost' : 'none'
    }
  }
  if (groups.length > 0) {return { groups, ungroupable: null, unattributed }}
  return { groups, ungroupable: columnSeen === 0 ? 'unknown' : 'all-null', unattributed }
}

/** 锚点 id 的显示截断（完整值一律留在 title 里，屏上只留前缀，别让 36 位 uuid 撑爆抽屉）。 */
export function shortSessionId(sessionId: string): string {
  return sessionId.length <= 12 ? sessionId : `${sessionId.slice(0, 12)}…`
}

/**
 * 一轮的会话锚点行（S5b，接在轮次钮后面，不另开一段 UI）。
 * 有锚点时截断显示、完整 id 进 title；其余四档只有文案，绝不拿 paneKey / terminalId 凑数。
 */
export function buildRunAnchorRow(group: RunGroup): HTMLElement {
  const row = withTestId(el('div', `run-anchor ${group.session}`), `run-anchor-${group.runId}`)
  if (group.session !== 'anchored') {
    row.textContent = RUN_SESSION_TEXT[group.session]
    return row
  }
  const label = el('span', 'run-anchor-label')
  label.textContent = '会话锚点'
  const id = el('span', 'run-anchor-id mono')
  const full = group.sessionId ?? ''
  id.textContent = shortSessionId(full)
  id.setAttribute('title', `这一轮的续跑会话锚点（observer 已过 D84 闸门）：${full}`)
  row.append(label, id)
  return row
}
