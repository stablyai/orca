/**
 * F-755 §1.4 的抽段落点，同时是 §1.3 的重绘守卫（摘要 + 滚动采集/恢复，见文件后半）。
 *
 * 本文件的前半是**逐字搬来的抽段**，不是新写的代码：board.tsx 现读 2848/2850（余 2），
 * 本单三件事的新逻辑一行都塞不进去，所以先按 F-750 / F-753 的先例把一整族**与本单无关**的
 * 纯读数口径搬出来，board.tsx 只留 import 与调用。搬出去的这一族是「板内洞察的聚合读数」
 * （usageInsight / agentKindEvidence / unknownAgentKinds + 底座三档常量）与两支同族的小工具
 * （applyTypography 写根节点变量、projectChipText 出顶栏 chip 文本）——判据、文案、顺序一个都没改，
 * 逐字等价由 board-rerender-guard.test.ts 的双哈希钉住。
 *
 * 为什么没把整段「洞察聚合」一次搬干：`failureInsight` 依赖的 `FAIL_CLASS_META_BY_NAME` 与
 * `type FailureBucket` 被既有的 board-status-styles.test.ts:149-156 钉死「该留在 board.tsx」，
 * 而那一格不在本单白名单里，动它就得改非白名单格子 ⇒ 那一格留在原处。
 *
 * 无状态闸（board-run-chain.test.ts 的 F-718 §2.3.2 口径，新格自觉对齐）：模块级只有 const /
 * 冻结表，无定时器、无 storage、不 import './board'；守卫的「上一帧摘要」由 createRerenderGuard()
 * 的闭包持有，board.tsx 是唯一的持有者。
 */
import type { FramePhaseState } from './board-frame-phase'
import { STATUS_LABELS, taskFailureView } from './board-projection.mjs'
import { failToneOf, type FailTone } from './board-status-styles'

/**
 * 新建任务的 agentKind 选项（shared 契约：worker 侧 CREATE_AGENT_KINDS，默认 qoder）。
 * 展示名对齐 orca 的 agent 目录（tui-agent-config.ts：qoder/qoderclicn + claude）；
 * qoder-cli 是无头底座（F-203：workspace.create + terminal 跑 qodercli --print）。
 *
 * F-706 也用它当「底座可用性」一格的成员表：**同一个常量**同时喂建单下拉与证据格，
 * 两边不可能各长一套。成员必须与 `worker/host/task-actions.mjs` 的 CREATE_AGENT_KINDS 逐字一致
 * （editor frame 不能 import worker 模块，所以这仍是硬编码副本，对拍由 board-insight.test.tsx 钉死）；
 * 本表**不许增删成员**，加底座要走 worker 侧闭集一起改。
 */
export const AGENT_KIND_OPTIONS: readonly { value: string; label: string }[] = [
  { value: 'qoder', label: 'QoderCli' },
  { value: 'qoder-cli', label: 'QoderCli 无头' },
  { value: 'claude-code', label: 'Claude Code' },
  { value: 'qoder-cn', label: 'QoderCli CN' }
]
export const DEFAULT_AGENT_KIND = 'qoder'

/**
 * editor.readTypography / editor.typography.changed 的 payload（形状见 .orca/types/orca-host）。
 * 字段全按 unknown 收：跨宿主边界，旧宿主或 hand-edited profile 给缺省/错型时只退兜底、不崩看板。
 */
export type EditorTypographyLike = {
  cssFontFamily?: unknown
  fontSize?: unknown
  fontWeight?: unknown
  lineHeight?: unknown
  fontLigatures?: unknown
}

/** F-508：BOARD_CSS 的 .fleet-board 规则消费的一组根节点 CSS 变量。 */
const TYPOGRAPHY_VARS = [
  '--fleet-font-family',
  '--fleet-font-size',
  '--fleet-font-weight',
  '--fleet-line-height',
  '--fleet-ligatures',
  '--fleet-ligature-features'
] as const

/**
 * 宿主编辑器字体写进根节点变量：先清空再逐字段校验写入，不可信字段一律回样式表兜底
 * （旧宿主同走这条路，默认观感与 F-508 之前零差异）。lineHeight=0 是 Orca 的「行高自动」
 * （plugin-host-api-editor-typography.ts:27-28），写进去会压塌行高，必须跳过留给 1.45；
 * ligatures 只在显式 false（人主动关掉）时写禁用值，liga/calt 口径跟 Monaco。
 */
export const applyTypography = (root: HTMLElement, typography: EditorTypographyLike): void => {
  for (const name of TYPOGRAPHY_VARS) {root.style.removeProperty(name)}
  const family =
    typeof typography?.cssFontFamily === 'string' ? typography.cssFontFamily.trim() : ''
  if (family !== '') {root.style.setProperty('--fleet-font-family', family)}
  const size = typeof typography?.fontSize === 'number' ? typography.fontSize : 0
  if (Number.isFinite(size) && size > 0) {root.style.setProperty('--fleet-font-size', `${size}px`)}
  const weight =
    typeof typography?.fontWeight === 'string' &&
    /^(normal|bold|[1-9]00)$/.test(typography.fontWeight)
      ? typography.fontWeight
      : ''
  if (weight !== '') {root.style.setProperty('--fleet-font-weight', weight)}
  const lineHeight = typeof typography?.lineHeight === 'number' ? typography.lineHeight : 0
  if (Number.isFinite(lineHeight) && lineHeight > 0) {
    root.style.setProperty('--fleet-line-height', `${lineHeight}px`)
  }
  if (typography?.fontLigatures === false) {
    root.style.setProperty('--fleet-ligatures', 'none')
    root.style.setProperty('--fleet-ligature-features', '"liga" 0, "calt" 0')
  }
}

/**
 * 顶栏项目 chip 的文本（F-710）：投影层在 projects[] 查不到这个项目（或它没名字）时把 name
 * 落成 projectId，裸 UUID 不许进用户可见文本——改画「未命名项目 + 前 8 位」，完整 id 留在 title。
 * `known === false` 的语义一字不动：未知项目照样出 chip、照样带 `? ` 前缀、照样可点筛选。
 */
export function projectChipText(option: { id: string; name: string; known: boolean }): string {
  const label =
    option.name === '' || option.name === option.id
      ? `未命名项目 ${option.id.slice(0, 8)}`
      : option.name
  return option.known ? label : `? ${label}`
}

/**
 * 失败聚合的「读不出原因」桶键。`taskFailureView` 对 status==='failed' 一定返回对象，但
 * `class` 可能是 null（时间线里没有可识别的原因令牌）。这一格**既不属于 FAIL_CLASSES 四类，
 * 也不许并进 'unclassified'**——后者是「reason 令牌没登记进表」的显式兜底，两回事，
 * 混一格就把「读不出原因」说成了「新 reason 没登记」。
 */
export const NO_EVIDENCE_CLASS = 'no_evidence'

/**
 * 任务集合 → 吞吐读数。`usage.turns` / `usage.tokens` 是 `number | null`：
 * **null 既不分子也不分母**——当 0 用会把均值往下拽，等于把「没数据」说成「很省」。
 * 两个字段各算各的分母（同一条任务可能只有 turns 没有 tokens），分母随读数一起交出去。
 */
export function usageInsight(tasks: readonly FleetTaskView[]): {
  scanned: number
  turnSamples: number
  tokenSamples: number
  avgTurns: number | null
  avgTokens: number | null
} {
  let turnSum = 0
  let turnSamples = 0
  let tokenSum = 0
  let tokenSamples = 0
  for (const task of tasks) {
    const turns = task?.usage?.turns
    if (typeof turns === 'number' && Number.isFinite(turns)) {
      turnSum += turns
      turnSamples += 1
    }
    const tokens = task?.usage?.tokens
    if (typeof tokens === 'number' && Number.isFinite(tokens)) {
      tokenSum += tokens
      tokenSamples += 1
    }
  }
  return {
    scanned: tasks.length,
    turnSamples,
    tokenSamples,
    avgTurns: turnSamples === 0 ? null : Math.round(turnSum / turnSamples),
    avgTokens: tokenSamples === 0 ? null : Math.round(tokenSum / tokenSamples)
  }
}

/**
 * 底座可用性的**全部**三档。插件侧没有任何宿主可用性通道（snapshot 不带、fleet.why 不带、
 * 协议也没有对应请求面），所以只有三种能自证的结论：
 * - `unverified`：快照里拿不到该 kind 的**终态**任务（一条任务都没有，或有任务但都还没跑完）；
 * - `recent_success`：最近一次落终态的任务是 done；
 * - `recent_failure`：最近一次落终态的任务是 failed。
 * 没有第四档：再往下说（「不可用」「这台机器拒了」）都需要宿主侧证据，而这里拿不到。
 */
export const AGENT_KIND_TIERS = Object.freeze(['unverified', 'recent_success', 'recent_failure'])

export const AGENT_KIND_TIER_LABELS: Readonly<Record<string, string>> = Object.freeze({
  unverified: '未验证',
  recent_success: '最近一次成功',
  recent_failure: '最近一次失败'
})

type AgentKindEvidence = {
  kind: string
  label: string
  tier: 'unverified' | 'recent_success' | 'recent_failure'
  tierLabel: string
  /** 快照里该 kind 的任务条数（含在跑的），0 就是「一条都没有」。 */
  observed: number
  /** 其中落了终态（done / failed）的条数——只有这些构成结局证据。 */
  outcomes: number
  /** 最近一次终态任务的分色轴（failed 才用得上；沿用 taskFailureView 的 tone，不另判）。 */
  tone: FailTone
  /** 最近一次终态任务；没有则 null。label 取 taskFailureView / STATUS_LABELS，不自造文案。 */
  recent: { id: string; status: string; label: string; at: string } | null
}

/** updatedAt 新→旧、同刻按 id——与 projectBoard 的 lane 内排序同一判据，别自立一套。 */
function byRecency(a: FleetTaskView, b: FleetTaskView): number {
  return (
    String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')) ||
    String(a.id).localeCompare(String(b.id))
  )
}

/** 任务是否已落终态（done / failed）。其余状态还没给出结局，不构成可用性证据。 */
function isTerminalOutcome(task: FleetTaskView): boolean {
  return task.status === 'done' || task.status === 'failed'
}

/**
 * 底座闭集 + snapshot.tasks → 每个 kind 的**证据**（不是判定）。
 * 「最近一次」按 updatedAt 取**终态**任务；非终态任务再新也不升格成结局。
 * 一条都没有 → unverified；只有进行中的任务同样 unverified（结局还没发生），
 * 这两种情形在 tierLabel 上同格，细节区别交给调用方的说明文本。
 */
export function agentKindEvidence(
  tasks: readonly FleetTaskView[],
  options: readonly { value: string; label: string }[] = AGENT_KIND_OPTIONS
): AgentKindEvidence[] {
  return options.map((option) => {
    let observed = 0
    let outcomes = 0
    let recent: FleetTaskView | null = null
    for (const task of tasks) {
      const kind = typeof task?.agentKind === 'string' ? task.agentKind.trim() : ''
      if (kind !== option.value) {continue}
      observed += 1
      if (!isTerminalOutcome(task)) {continue}
      outcomes += 1
      if (recent === null || byRecency(task, recent) < 0) {recent = task}
    }
    const failure = recent === null ? null : taskFailureView(recent)
    const tier =
      recent === null
        ? 'unverified'
        : recent.status === 'done'
          ? 'recent_success'
          : 'recent_failure'
    return {
      kind: option.value,
      label: option.label,
      tier,
      tierLabel: AGENT_KIND_TIER_LABELS[tier],
      observed,
      outcomes,
      tone: tier === 'recent_failure' ? failToneOf(failure) : 'system',
      recent:
        recent === null
          ? null
          : {
              id: recent.id,
              status: recent.status,
              label:
                tier === 'recent_failure'
                  ? (failure?.label ?? STATUS_LABELS.failed)
                  : (STATUS_LABELS[recent.status] ?? recent.status),
              at: String(recent.updatedAt ?? '')
            }
    }
  })
}

/**
 * 快照里出现、但**不在闭集里**的 agentKind（脏值 / 老库 / 别的底座）。
 * 单列出来而不是塞进上面四格：闭集是创建侧的闸门（D58），板面把它显示成「表外」就是证据，
 * 悄悄归并到某个成员才是造假。
 */
export function unknownAgentKinds(
  tasks: readonly FleetTaskView[],
  options: readonly { value: string; label: string }[] = AGENT_KIND_OPTIONS
): { kind: string; count: number }[] {
  const known = new Set(options.map((option) => option.value))
  const counts = new Map<string, number>()
  for (const task of tasks) {
    const kind = typeof task?.agentKind === 'string' ? task.agentKind.trim() : ''
    if (kind === '' || known.has(kind)) {continue}
    counts.set(kind, (counts.get(kind) ?? 0) + 1)
  }
  return [...counts]
    .map(([kind, count]) => ({ kind, count }))
    .sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind))
}

/** 稳定序列化：数组保序、对象按键排序、`undefined` 键丢掉、其余交给 JSON 口径（桥送来的是 parse 产物）。 */
export function stableSerialize(value: unknown): string {
  if (value === null || typeof value !== 'object') {return JSON.stringify(value) ?? 'null'}
  if (Array.isArray(value)) {return `[${value.map(stableSerialize).join(',')}]`}
  const record = value as Record<string, unknown>
  return `{${Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort()
    .map((key) => `${key}:${stableSerialize(record[key])}`)
    .join(',')}}`
}

/**
 * 整帧内容摘要 = 去掉 `revision` 的稳定序列化（键序一并排掉：拉取响应与推送帧的对象构造顺序不必相同）。
 * 按整帧而不是按字段清单，因为板面**全字段**都画：卡片各行、抽屉 events、洞察带 usage、依赖徽标
 * dependsOn 全都上屏。侧栏 `digestOf` 那张排除表在这儿一条都不成立（它敢排除 events 是因为 miniView
 * 一个都不读），照抄的后果是「改了抽屉里的东西板面不再重绘」，比多画一帧严重得多。唯一自证的排除项
 * 是 `revision`：worker 每轮无条件 +1（observer.mjs:1288-1290），而 board.tsx 从不把它画上屏。
 * 代价（实测 Node 22、200 条任务、单事件 ≤512 字符）：88KB（无事件）→ 序列化 2.2ms + 比对 1.0ms；
 * 421KB（3 事件）→ 3.9 / 2.8；2.3MB（打满 20 事件）→ 14.6 / 15.4。每帧只付一次（只在 applySnapshot
 * 里算，交互重绘不算），换回「一字未变时不再重建 200 张卡 + 抽屉 + 洞察带的整棵 DOM」——重建连同布局
 * 是它的数倍且**每次推送**都得付。用字符串全等而非数字哈希：摘要撞上就是板面静默不更新。
 */
export function digestOf(value: FleetSnapshot | null): string {
  if (value === null) {return 'null'}
  return stableSerialize({ ...value, revision: undefined })
}

export type RerenderGuard = {
  /** 这一帧该不该重绘：快照内容与帧相位提示条都一字未变 → false，调用方整帧跳过。 */
  shouldRender(value: FleetSnapshot | null, state: FramePhaseState): boolean
  /** 重绘前：按稳定键采下当前滚动偏移（只记真有偏移的，0 不必还原）。 */
  captureScroll(root: Element): Map<string, ScrollPosition>
  /** 重绘后：按**同一套键**还原；键找不到的（那条泳道被筛掉了）直接丢弃。 */
  restoreScroll(root: Element, saved: Map<string, ScrollPosition>): void
  /** 当前生效的整帧键（null = 还没接受过任何帧）；给测试与自检用，不参与渲染。 */
  digest(): string | null
}

/**
 * 「上一帧」的持有者，也是滚动跨重绘的入口。首帧永不跳过（基线 `null`，整帧键恒为字符串）；
 * 跳过时调用方连 armedCancel 都不复位（§1.3）——没变化就没有状态可复位，守卫不碰业务状态。
 * 整帧键 = 摘要 + 帧相位档 + 提示条：相位也画上屏（占位符、空态横幅、错误条），只比快照的话，
 * 「失败后重拉回同一份内容」会被跳过，把错误条永久留在屏上。
 */
export function createRerenderGuard(): RerenderGuard {
  let last: string | null = null
  return {
    shouldRender: (value: FleetSnapshot | null, state: FramePhaseState) => {
      const notice = state.notice()
      const frame =
        notice === null ? state.phase() : `${state.phase()}|${notice.kind}|${notice.text}`
      const next = `${digestOf(value)}\n${frame}`
      if (next === last) {return false}
      last = next
      return true
    },
    captureScroll: (root: Element) => collectScrollPositions(root),
    restoreScroll: (root: Element, saved: Map<string, ScrollPosition>) => {
      restoreScrollPositions(root, saved)
    },
    digest: () => last
  }
}

export type ScrollPosition = { top: number; left: number }

/**
 * 滚动采集清单（§1.3 的最小集）。`from` 决定键从哪取：`lane` = 泳道 `data-lane`（筛选改了 DOM 顺序
 * 也不会串到别的泳道）、`testid` = 节点 `data-testid`、`fixed` = 整板唯一又没有标识的区域。一律不许用
 * 「第 N 个元素」下标——筛选一改就错位到别人身上。`key`：lane 是前缀（防撞 testid 名），fixed 是键本身。
 */
export const SCROLL_REGIONS: readonly {
  selector: string
  from: 'lane' | 'testid' | 'fixed'
  key: string
}[] = Object.freeze([
  { selector: '.lane-body', from: 'lane', key: 'lane:' },
  { selector: '[data-testid="board"]', from: 'testid', key: '' },
  { selector: '.detail-body', from: 'fixed', key: 'detail-body' },
  { selector: '[data-testid="timeline"]', from: 'testid', key: '' },
  { selector: '[data-testid="why"]', from: 'testid', key: '' },
  { selector: '[data-testid="diff-patch"]', from: 'testid', key: '' },
  { selector: '.tree-canvas-wrap', from: 'fixed', key: 'tree-canvas-wrap' }
])

function scrollKeyOf(node: Element, region: (typeof SCROLL_REGIONS)[number]): string | null {
  if (region.from === 'fixed') {return region.key}
  const attr = region.from === 'lane' ? 'data-lane' : 'data-testid'
  // 泳道体没有自己的标识：`data-lane` 挂在外层 section.lane 上，按祖先取才串不了道。
  const raw = (region.from === 'lane' ? node.closest(`[${attr}]`) : node)?.getAttribute(attr) ?? ''
  if (raw === '') {return null}
  return `${region.key}${raw}`
}

/** 按清单把「键 ↔ 节点」配对；同一键只认第一个（板面上本应唯一），缺标识的整条跳过。 */
function scrollNodes(root: Element): { key: string; node: Element }[] {
  const found: { key: string; node: Element }[] = []
  const seen = new Set<string>()
  for (const region of SCROLL_REGIONS) {
    for (const node of Array.from(root.querySelectorAll(region.selector))) {
      const key = scrollKeyOf(node, region)
      if (key === null || seen.has(key)) {continue}
      seen.add(key)
      found.push({ key, node })
    }
  }
  return found
}

export function collectScrollPositions(root: Element): Map<string, ScrollPosition> {
  const saved = new Map<string, ScrollPosition>()
  for (const { key, node } of scrollNodes(root)) {
    const top = node.scrollTop
    const left = node.scrollLeft
    if (top !== 0 || left !== 0) {saved.set(key, { top, left })}
  }
  return saved
}

/**
 * 重绘后还原：按**同一套键**重新定位节点，找不到的键直接丢掉（那条泳道被筛掉了，旧偏移不许套到别的
 * 泳道上）。与焦点/光标恢复并列、互不覆盖——板面里这段排在焦点之后（focus() 会把容器带到顶部）。
 */
export function restoreScrollPositions(root: Element, saved: Map<string, ScrollPosition>): void {
  if (saved.size === 0) {return}
  for (const { key, node } of scrollNodes(root)) {
    const position = saved.get(key)
    if (position === undefined) {continue}
    node.scrollTop = position.top
    node.scrollLeft = position.left
  }
}
