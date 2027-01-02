/**
 * F-726 第 4 轮 §2.1：board.tsx 的 0-indent「事件文案族」整族逐字搬进这里（逐字证明见
 * board-event-text.test.ts 的 sha256 断言）。
 *
 * 这九个成员本来就是模块级纯函数，搬过来缩进层级没变，所以函数体连 doc 注释一个字节都没改。
 * 导出面只开 board.tsx 真正消费的四个（LANE_EMPTY_HINTS / cardBodyText / eventLineText /
 * buildEventRow）；族内互调（EVENT_KIND_LABELS / humanPhrase / splitEventLine / detailBody /
 * eventRowText）留在本模块私有，不为了少写 import 就 export 出去。
 *
 * F-718 口径：只读入参、只返回字符串与 DOM 节点，不持状态、无定时器、不 import './board'。
 * 带 setTimeout 的 copyToClipboard 仍留在 board.tsx，没跟着搬。
 */
import { HOST_ENV_REDACTION, MACHINE_TOKEN_RE, stripHostEnvNoise } from './board-host-env'
import { eventReasonInfo } from './board-projection.mjs'
import { eventTimeText } from './board-run-chain'
import { el, withTestId } from './board-tree-dom-layout'

/**
 * 事件 kind → 中文短标签（**只在抽屉明细面用**；卡片概览面按 D64 一律不露 kind 本身）。
 * 真机普查的 kind 已补齐：tool_call 一个 kind 就占生产库约 74% 的事件流量，此前不在表里，
 * 于是不管卡片还是抽屉都只能吐出原始令牌。
 *
 * D64 之后这张表**不是安全边界**：卡片的判定方向已反转成「默认不显示，除非证明是人话」，
 * 漏登记一个 kind 的代价只剩「抽屉里那一行显示原始 kind 而不是中文标签」，
 * 再也不会让裸令牌漏进卡片正文。所以新 kind 来了不必先改这里也能保住正确性。
 * agent_state 是 observer 摘要专用的声明式 kind（宿主 agent 观测，不落 events 表），
 * 见 worker/observer/observer.mjs 的 summarizeAgentNote。
 */
const EVENT_KIND_LABELS: Record<string, string> = {
  created: '已创建',
  approved: '已批准',
  rejected: '已驳回',
  transition: '状态变更',
  claimed: '已认领',
  launched: '已启动',
  queued: '已排队',
  paused: '已暂停',
  resumed: '已续跑',
  answered: '已答复',
  injected: '已注入',
  needs_you: '待你处理',
  done: '已完成',
  failed: '失败',
  seen: '已读',
  note: '备注',
  timeout: '超时',
  auto_resumed: '自动续跑',
  timeout_final: '超时收尾',
  recycle_hint: '回收提示',
  change_summary: '变更概要',
  merge_pending: '合入需人工',
  salvage: '已抢救改动',
  tool_call: '工具调用',
  headless_output: '无头输出',
  headless_result: '无头结果',
  circuit_open: '熔断触发',
  dependency: '依赖等待',
  output: '输出',
  intervention: '人工干预',
  agent_state: '宿主终端'
}

/** 各 lane 空态提示：告诉用户这条 lane 在等什么，而不是留一片空白。 */
export const LANE_EMPTY_HINTS: Record<string, string> = {
  needs_you: '新建任务后在这里批准派发',
  queued: '批准后进这里排队，调度器认领后开跑',
  running: '被认领的 agent 在这里运行',
  review: '跑完的任务在这里等你过目',
  done: '通过或失败的任务归档在这里'
}

/**
 * 人话判定——D64 反转后的唯一入口：返回非空即「可以上卡片」，返回空即「卡片不显示」。
 * 三道关卡，缺一即空：非空、不是机器令牌形状、剔掉宿主环境泄露行后还剩内容。
 * 注意方向：这里没有「认识的 kind 才拦」这种白名单，**不认识的一律拦**，所以补不补
 * EVENT_KIND_LABELS 都不会让新 kind 裸奔进正文。
 */
function humanPhrase(text: string): string {
  const trimmed = text.trim()
  if (trimmed === '' || MACHINE_TOKEN_RE.test(trimmed)) {return ''}
  return stripHostEnvNoise(trimmed)
}

/**
 * `kind: 文本` → 拆开。前缀只要**长得像机器令牌**就拆（不再要求它已登记），
 * 这是 D64 的关键一环：未登记 kind 的摘要串也必须被拆成「令牌 + 正文」，
 * 令牌交显示层处置，正文才走人话判定——否则整串会被当成散文原样露出。
 * 前缀不是令牌形状时返回 null：那是普通文本里有个冒号（`见日志: 第 3 行`），别乱拆。
 */
function splitEventLine(raw: string): { kind: string; text: string } | null {
  let kind = ''
  let text = ''
  const colon = raw.indexOf(': ')
  if (colon !== -1) {
    kind = raw.slice(0, colon)
    text = raw.slice(colon + 2).trim()
  } else if (raw.endsWith(':')) {
    // 摘要串被 trim 掉尾随空格后只剩 `kind:`（正文为空），同样按机器前缀拆掉，别让它当散文露出。
    kind = raw.slice(0, -1)
  } else {
    return null
  }
  kind = kind.trim()
  if (kind === '' || !MACHINE_TOKEN_RE.test(kind)) {return null}
  return { kind, text }
}

/**
 * 卡片正文（概览面）—— D64 反转后的判定规则，逐字如下：
 * **默认什么都不显示，只有能证明是「人话」的文本才进正文。**放行三类、拦截四类：
 * 放行 ① `kind: text` 摘要里那个过了人话判定的 text（不论 kind 是否登记，kind 本身永不上卡片）；
 * ② 本身就是散文的整串（冒号前的前缀不是机器令牌形状）；③ 有值且不与其他块重复。
 * 拦截 ① 纯机器令牌（`tool_call`、`launched` 这种裸 kind，含未登记的 kind）；② 空 text 的摘要；
 * ③ 终止原因机器码（rejected/agent_error，已由失败徽标给人话标签，不重复）；
 * ④ 宿主环境泄露行（提示符/盘符路径，安全要求）；⑤ 与问答块同一句的提问。
 * 未知 kind 不给「未知错误」空壳、也不原样吐令牌——直接空着，明细面才是查证据的地方。
 * 与抽屉的分工见 eventLineText。
 */
export function cardBodyText(card: FleetTaskView): string {
  const raw = typeof card.lastEvent === 'string' ? card.lastEvent.trim() : ''
  if (raw === '') {return ''}
  const split = splitEventLine(raw)
  // D6：rejected / agent_error 这类终止原因已由失败徽标给出人话标签，正文不再重复机器码。
  if (split === null) {return humanPhrase(raw)}
  const text = humanPhrase(split.text)
  if (text === '') {return ''}
  if (card.needsYou?.question === text) {return ''}
  return text
}

/**
 * 抽屉 lastEvent 行（明细面）—— 同一族判定，**故意**与卡片不同的露出边界（D64）：
 * 明细面是查证据的地方，允许多露「机器证据本身」：
 * ① 已登记 kind → 中文标签；未登记 kind（含 `brand_new_kind`）→ **原始 kind 照留**，
 *    那是真机出现过、标签表还没跟上的一手线索；② 空 text 只剩标签，不像卡片那样隐去整行；
 * ③ 没有 `kind: ` 前缀的裸令牌也原样显示。
 * 唯一不因面放宽的是宿主环境泄露：提示符/盘符路径在抽屉同样被剔掉，只留「已被隐藏」的占位——
 * 明细面多露令牌、不多露泄露。
 */
export function eventLineText(raw: string | null | undefined): string {
  const text = typeof raw === 'string' ? raw.trim() : ''
  if (text === '') {return '暂无事件'}
  const split = splitEventLine(text)
  if (split === null) {
    if (MACHINE_TOKEN_RE.test(text)) {return EVENT_KIND_LABELS[text] ?? text}
    return detailBody(text)
  }
  const label = EVENT_KIND_LABELS[split.kind] ?? split.kind
  const body = detailBody(split.text)
  return body === '' ? label : `${label}：${body}`
}

/** 明细面正文：按行剔掉宿主环境泄露；全被剔掉时给占位，让人看得见「这里被过滤了」。 */
function detailBody(text: string): string {
  if (text === '') {return ''}
  const kept = stripHostEnvNoise(text)
  return kept === '' ? HOST_ENV_REDACTION : kept
}

/**
 * 抽屉事件流单行（明细面，结构化 events）：kind 翻译（未登记的原样显示，与 eventLineText 同一条
 * 边界——明细面多露机器证据），text 为空只剩标签，两者皆空为空串。
 * text 走 detailBody：宿主环境泄露在明细面同样按行剔掉，只留占位。
 */
function eventRowText(event: {
  kind?: unknown
  text?: unknown
  reason?: unknown
  actor?: unknown
}): string {
  const kind = typeof event?.kind === 'string' ? event.kind.trim() : ''
  const label = kind === '' ? '' : (EVENT_KIND_LABELS[kind] ?? kind)
  const text = detailBody(typeof event?.text === 'string' ? event.text.trim() : '')
  // D6：transition 的 text 常是机器 reason（observer 兜底把 reason 压进摘要），
  // 有可识别原因时只留「状态变更」，具体原因由人话标签承接。
  if (kind === 'transition' && eventReasonInfo(event) !== null) {
    return label
  }
  if (label === '') {return text}
  return text === '' ? label : `${label}：${text}`
}

/** 抽屉事件流的一行：时间（本地 HH:mm，解析不出就不摆）+ 行文本 + 终止原因标签，全走 textContent 防注入。 */
export function buildEventRow(event: {
  kind?: unknown
  text?: unknown
  reason?: unknown
  actor?: unknown
  at?: unknown
}): HTMLElement {
  const row = el('div', 'event')
  const timeText = eventTimeText(event?.at)
  if (timeText !== '') {
    const time = el('span', 'event-time mono tabular')
    time.textContent = timeText
    row.appendChild(time)
  }
  const msg = el('span', 'msg')
  msg.textContent = eventRowText(event)
  row.appendChild(msg)
  // D6：人拒与跑挂都落 failed，唯一的分水岭在 transition 的 reason/actor；标签的 title 摆原始字段。
  const reason = eventReasonInfo(event)
  if (reason !== null) {
    const tag = withTestId(el('span', 'mini reason-tag'), 'reason-tag')
    tag.textContent = reason.label
    tag.setAttribute(
      'title',
      reason.actor === ''
        ? `reason=${reason.reason}`
        : `reason=${reason.reason} · actor=${reason.actor}`
    )
    row.appendChild(tag)
  }
  return row
}
