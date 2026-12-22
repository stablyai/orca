/**
 * F-726 第 3 轮 §2.1：洞察带（折叠摘要 + 展开五格）从 editor/board.tsx 的 mountBoard 闭包里
 * 逐字搬出来（逐字证明见 board-insight-band.test.ts 的 LOGIC + COPY 双哈希断言）。九个函数
 * （7 个 builder + insightGroup / insightStatRow）做成 renderInsightBand 的内层函数，缩进层级
 * 与在 mountBoard 里时相同，函数体因此一个字节都不必改；快照字段名 = 闭包变量名，照第 2 轮
 * board-token-modal.ts。导出**不叫 buildInsightBand**：board.tsx:3231 那个搬进来的 builder
 * 本身就叫这名字，同名要么互相遮蔽、要么给它改名，而改名就破逐字哈希对拍。
 * 无状态闸不许本模块 import './board'，而五格的读数与分色工具（failureInsight / usageInsight /
 * agentKindEvidence / unknownAgentKinds / pillClass / kindTierPillClass / EMPTY_SNAPSHOT）与
 * occupancyTitle 全是 board.tsx 的符号：occupancyTitle 还服务 buildToolbar 的 meter title，
 * 分色轴还服务卡片与抽屉；第 5 轮 §2.2 起分色族含 FailTone 住在 board-status-styles.ts，本模块
 * 只从那里取类型、函数仍由 board.tsx 注入，一律走 deps 注入、绝不复制第二份。
 * F-718 口径：本模块只有「接参数 → 返回 DOM」。insightsOpen 与 toggleInsights 的**持有者仍在
 * board.tsx 的 mount 闭包**——折叠是呈现不是筛选，但它是状态，写入一次都不经过本模块。
 */
import { el, withTestId } from './board-tree-dom-layout'
import { starvationLine, type projectBoard } from './board-projection.mjs'
import { eventTimeText } from './board-run-chain'
import type { FailTone } from './board-status-styles'

/** projectBoard 的返回体（board-projection.mjs 纯函数），本模块只读不写。 */
type BoardView = ReturnType<typeof projectBoard>

/** 一次渲染的洞察带读数快照——三个字段全是只读值，每渲染现取现传。 */
export type InsightBandSnapshot = {
  board: BoardView
  snapshot: FleetSnapshot | null
  insightsOpen: boolean
}

/**
 * 洞察带要回调的动作与读数口径，全由 board.tsx 注入（后七个的来由见文件头）；
 * 返回体只列带内真正读到的字段，不复制 board.tsx 的完整视图类型。
 */
export type InsightBandDeps = {
  openDrawer: (taskId: string) => void
  openNewTaskModal: () => void
  toggleInsights: () => void
  occupancyTitle: (board: BoardView) => string
  visibleLaneCards: (board: BoardView) => FleetTaskView[]
  failureInsight: (tasks: readonly FleetTaskView[]) => {
    scanned: number
    failedTotal: number
    buckets: {
      key: string
      tone: FailTone
      label: string
      count: number
      examples: Array<{ id: string; label: string }>
    }[]
  }
  usageInsight: (tasks: readonly FleetTaskView[]) => {
    scanned: number
    turnSamples: number
    tokenSamples: number
    avgTurns: number | null
    avgTokens: number | null
  }
  agentKindEvidence: (tasks: readonly FleetTaskView[]) => {
    kind: string
    label: string
    tier: string
    tierLabel: string
    observed: number
    outcomes: number
    recent: { id: string; label: string; at: string } | null
  }[]
  unknownAgentKinds: (tasks: readonly FleetTaskView[]) => { kind: string; count: number }[]
  pillClass: (status: string, failTone?: FailTone) => string
  kindTierPillClass: (row: { tier: string; tone?: string }) => string
  EMPTY_SNAPSHOT: FleetSnapshot
}

/** 洞察带入口：折叠画一行摘要，展开画那五格；判定权在 board.tsx 的 insightsOpen。 */
export const renderInsightBand = (
  { board, snapshot, insightsOpen }: InsightBandSnapshot,
  {
    openDrawer,
    openNewTaskModal,
    toggleInsights,
    occupancyTitle,
    visibleLaneCards,
    failureInsight,
    usageInsight,
    agentKindEvidence,
    unknownAgentKinds,
    pillClass,
    kindTierPillClass,
    EMPTY_SNAPSHOT
  }: InsightBandDeps
): HTMLElement => {
  /** 洞察格外壳：标题 + 一行读数 + 明细行。title 属性写清数据源，读者能当场核对口径。 */
  const insightGroup = (
    testId: string,
    label: string,
    title: string
  ): { group: HTMLElement; head: HTMLElement; rows: HTMLElement } => {
    const group = withTestId(el('section', 'insight'), testId)
    group.setAttribute('aria-label', label)
    group.setAttribute('title', title)
    const name = el('div', 'insight-label')
    name.textContent = label
    const head = el('div', 'insight-head')
    const rows = withTestId(el('div', 'insight-rows'), `${testId}-rows`)
    group.append(name, head, rows)
    return { group, head, rows }
  }

  /** 读数格的一行：`标签 <b>数值</b> 说明`；数值为 null 一律「无数据」，绝不塌成 0。 */
  const insightStatRow = (
    testId: string,
    label: string,
    value: string,
    note: string,
    title: string
  ): HTMLElement => {
    const row = withTestId(el('div', 'insight-row'), testId)
    const num = el('b', 'tabular')
    num.textContent = value
    const tail = el('span', 'insight-more')
    tail.textContent = note
    row.append(`${label} `, num, tail)
    row.setAttribute('title', title)
    return row
  }

  /** 失败分类一格：例子直接开抽屉——抽屉里就是注入 / 聚焦的落点（F-706 的可达性半边）。 */
  const buildFailureInsight = (visible: FleetTaskView[]): HTMLElement => {
    const insight = failureInsight(visible)
    const box = insightGroup(
      'insight-failures',
      '失败分类',
      `口径：与卡片上的失败徽标同一次分类，只统计当前筛选可见的 ${String(insight.scanned)} 张卡`
    )
    const total = withTestId(el('span'), 'insight-failures-total')
    const num = el('b', 'tabular')
    num.textContent = String(insight.failedTotal)
    const of = el('span', 'insight-more')
    of.textContent = `可见 ${String(insight.scanned)} 张`
    total.append('失败 ', num, of)
    box.head.appendChild(total)
    if (insight.buckets.length === 0) {
      const none = el('div', 'insight-row')
      none.textContent = '无失败任务'
      box.rows.appendChild(none)
    }
    for (const bucket of insight.buckets) {
      const row = withTestId(el('div', 'insight-row'), `insight-fail-${bucket.key}`)
      row.setAttribute('data-count', String(bucket.count))
      const pill = el('span', `pill ${pillClass('failed', bucket.tone)}`)
      pill.textContent = bucket.label
      const count = el('b', 'tabular')
      count.textContent = String(bucket.count)
      row.append(pill, count)
      for (const example of bucket.examples) {
        const btn = withTestId(
          el('button', 'mini insight-example'),
          `insight-fail-example-${example.id}`
        )
        btn.setAttribute('type', 'button')
        btn.setAttribute('title', `打开 ${example.id} 的抽屉（注入 / 聚焦在抽屉里）`)
        btn.textContent = `${example.id} ${example.label}`
        btn.addEventListener('click', () => openDrawer(example.id))
        row.appendChild(btn)
      }
      const rest = bucket.count - bucket.examples.length
      if (rest > 0) {
        const more = el('span', 'insight-more')
        more.textContent = `等 ${String(rest)} 条`
        row.appendChild(more)
      }
      box.rows.appendChild(row)
    }
    return box.group
  }

  /** 队列饥饿一格：文本一律出自 starvationLine / board.starvation，这里不重算任何措辞。 */
  const buildStarvationInsight = (board: ReturnType<typeof projectBoard>): HTMLElement => {
    const box = insightGroup(
      'insight-starvation',
      '队列饥饿',
      board.starvation === ''
        ? '口径：与排队泳道副标题同源 · 当前没有饥饿记录'
        : `口径：与排队泳道副标题同源 · ${board.starvation}`
    )
    const entries = Array.isArray(snapshot?.starvation) ? snapshot.starvation : []
    // starvationLine 已经带「被 N 条挡住 / 最长 X」的措辞，这里只按项目拆行，一个字符都不重算。
    const lines = entries
      .map((entry, index) => ({ entry, index, line: starvationLine(entry) }))
      .filter((item) => item.line !== '')
    box.head.textContent =
      lines.length === 0 ? '无饥饿记录' : `${String(lines.length)} 个项目排队被占满`
    if (lines.length === 0) {
      const none = el('div', 'insight-row')
      none.textContent = '没有项目排队被占满（名额没用完，或没有排队任务）'
      box.rows.appendChild(none)
    }
    for (const item of lines) {
      const row = withTestId(
        el('div', 'insight-row'),
        `insight-starvation-${String(item.entry.projectId ?? `#${String(item.index)}`)}`
      )
      const name = el('span', 'id')
      name.textContent = item.entry.projectName ?? item.entry.projectId ?? '未命名项目'
      const text = el('span')
      text.textContent = item.line
      row.append(name, text)
      box.rows.appendChild(row)
    }
    return box.group
  }

  /** 吞吐 / 占用一格：used/cap 出自 board.concurrency（与工具栏占用条同一句 title）。 */
  const buildThroughputInsight = (
    board: ReturnType<typeof projectBoard>,
    visible: FleetTaskView[]
  ): HTMLElement => {
    const box = insightGroup(
      'insight-throughput',
      '吞吐 / 占用',
      '口径：占用与工具栏并发条同源（运行中 + 待审 / 名额）；均值只统计当前筛选可见、且该读数是数字的任务，读不出的那条既不进分子也不进分母'
    )
    const usage = usageInsight(visible)
    // 两个口径分开说清：均值只看当前筛选可见的卡（与失败聚合同一份），占用是快照全量的名额数。
    box.head.textContent = `当前可见 ${String(usage.scanned)} 张卡的平均`
    box.rows.appendChild(
      insightStatRow(
        'insight-occupancy',
        '占用',
        `${String(board.concurrency.used)}/${String(board.concurrency.cap)}`,
        '运行中 + 待审 / 名额',
        occupancyTitle(board)
      )
    )
    // 分母**单独说明**：均值只算「该字段是有限数」的那几条，null 不进分子也不进分母。
    // 读法给操作者口径（「N 条中 M 条有读数」），字段名只留在上面的 title 里。
    box.rows.appendChild(
      insightStatRow(
        'insight-usage-turns',
        '平均轮次',
        usage.avgTurns === null ? '无数据' : String(usage.avgTurns),
        `（${String(usage.scanned)} 条中 ${String(usage.turnSamples)} 条有读数）`,
        usage.avgTurns === null
          ? '快照里没有任何一条任务带 usage.turns 读数（null 不当 0）'
          : `只按 ${String(usage.turnSamples)} 条 usage.turns 为数字的任务求均值；usage.turns 为 null 的 ${String(usage.scanned - usage.turnSamples)} 条既不计入分子也不计入分母`
      )
    )
    box.rows.appendChild(
      insightStatRow(
        'insight-usage-tokens',
        '平均 token',
        usage.avgTokens === null ? '无数据' : String(usage.avgTokens),
        `（${String(usage.scanned)} 条中 ${String(usage.tokenSamples)} 条有读数）`,
        usage.avgTokens === null
          ? '快照里没有任何一条任务带 usage.tokens 读数（null 不当 0）'
          : `只按 ${String(usage.tokenSamples)} 条 usage.tokens 为数字的任务求均值；usage.tokens 为 null 的 ${String(usage.scanned - usage.tokenSamples)} 条既不计入分子也不计入分母`
      )
    )
    return box.group
  }

  /**
   * 底座可用性一格（F-706，**最容易做假的地方**）：闭集成员 + 快照里该 kind 最近一次落终态的结局。
   * 插件侧没有宿主可用性通道（snapshot 不带、fleet.why 不带、也没有对应请求面），所以
   * **不许判定「不可用」**，也不许把任何环境事实写死在这里：
   * - 该 kind 在快照里没有任何终态任务 → 「未验证」（一条都没有 / 有但都还没跑完，都归这一档）；
   * - 最近一次是 done → 「最近一次成功」；
   * - 最近一次是 failed → 「最近一次失败」（**只是这一次失败的分类**，不升格成底座不可用）。
   * 口径用 snapshot 全量、不跟随筛选：把某个项目筛掉不该让一个底座凭空变成「未验证」。
   */
  const buildBaseInsight = (): HTMLElement => {
    const tasks = snapshot?.tasks ?? EMPTY_SNAPSHOT.tasks
    const rows = agentKindEvidence(tasks)
    const unknown = unknownAgentKinds(tasks)
    const box = insightGroup(
      'insight-bases',
      '底座可用性',
      '数据源：agentKind 闭集（worker CREATE_AGENT_KINDS 同成员）+ snapshot.tasks 全量的最近一次终态结局；插件侧没有宿主可用性通道，所以这里只摆证据、不下「可用 / 不可用」结论'
    )
    const closed = el('b', 'tabular')
    closed.textContent = String(rows.length)
    const observed = el('b', 'tabular')
    observed.textContent = String(tasks.length)
    box.head.append('闭集 ', closed, '· 快照 ', observed, ' 条')
    for (const row of rows) {
      const kindRow = withTestId(el('div', 'insight-row'), `insight-kind-${row.kind}`)
      kindRow.setAttribute('data-tier', row.tier)
      const pill = el('span', `pill ${kindTierPillClass(row)}`)
      pill.textContent = row.tierLabel
      const name = el('b')
      name.textContent = row.label
      const token = el('span', 'id')
      token.textContent = row.kind
      const detail = el('span', 'insight-more')
      let title: string
      if (row.recent === null) {
        detail.textContent =
          row.observed === 0 ? '快照里没有该底座的任务' : `${String(row.observed)} 条都还没落终态`
        title = `未验证：快照里拿不到 ${row.kind} 的终态任务。无观测既不代表可用，也不代表不可用。`
      } else {
        const at = eventTimeText(row.recent.at)
        detail.textContent = `${row.recent.id} ${row.recent.label}${at === '' ? '' : ` · ${at}`}`
        title =
          row.tier === 'recent_failure'
            ? `${row.kind} 最近一次任务 ${row.recent.id} 以 failed 收场（${row.recent.label}）。这只说这一次结局，不升格成「该底座不可用」——插件侧没有能自证可用性的通道。`
            : `${row.kind} 最近一次任务 ${row.recent.id} 落 done（快照内该 kind 观测 ${String(row.observed)} 条、终态 ${String(row.outcomes)} 条）。`
      }
      kindRow.append(pill, name, token, detail)
      kindRow.setAttribute('title', title)
      box.rows.appendChild(kindRow)
    }
    if (unknown.length > 0) {
      const row = withTestId(el('div', 'insight-row'), 'insight-kind-unknown')
      row.textContent = `闭集之外：${unknown.map((item) => `${item.kind}（${String(item.count)} 条）`).join('、')}`
      row.setAttribute(
        'title',
        '创建侧闭集见 worker/host/task-actions.mjs 的 CREATE_AGENT_KINDS；表外值不归进上面任何一格，只按快照原样列出。'
      )
      box.rows.appendChild(row)
    }
    const note = withTestId(el('div', 'insight-note'), 'insight-bases-note')
    note.textContent =
      '只有三档：未验证 / 最近一次成功 / 最近一次失败。没有第四档——再细的结论要宿主可用性通道，插件侧没有。'
    box.rows.appendChild(note)
    return box.group
  }

  /** 指挥入口一格（F-706）：建单的第二个落点 + 注入 / 聚焦在哪儿的一句话指路。 */
  const buildCommandInsight = (): HTMLElement => {
    const box = insightGroup(
      'insight-commands',
      '指挥入口',
      '全部走既有请求面：建单 fleet.createTask，注入 / 聚焦 / 批准 / 驳回 fleet.action——本单不新增通道'
    )
    const create = withTestId(el('button', 'btn'), 'insight-command-create')
    create.setAttribute('type', 'button')
    create.textContent = '新建任务'
    create.addEventListener('click', () => openNewTaskModal())
    const note = el('span', 'insight-more')
    note.textContent = '与工具栏同一个弹层'
    box.head.append(create, note)
    const where = el('div', 'insight-note')
    where.textContent =
      '注入：running / paused / failed 的卡片钮直接开抽屉，文本在抽屉里输。聚焦终端：抽屉里按 paneKey 给。'
    box.rows.appendChild(where)
    return box.group
  }

  /**
   * 洞察带外壳（F-708）：折叠态是一行摘要，展开态是那五格。
   *
   * **摘要不许有第二套计算**：五格永远先照常 build 出来，折叠时只读每格 `.insight-head` 的
   * 文本节点拼成摘要（testid 前缀刻意用复数 `insights-`，与展开态的 `insight-*` 格不混）。
   * 折叠是呈现不是筛选：可见卡、counts、名额全部照旧，本函数只决定这些结果画在哪儿。
   */
  const buildInsightBand = (board: ReturnType<typeof projectBoard>): HTMLElement => {
    const band = withTestId(el('div', 'insights'), 'insights')
    const toggle = withTestId(el('button', 'tree-caret insight-toggle'), 'insights-toggle')
    toggle.setAttribute('type', 'button')
    toggle.setAttribute('aria-expanded', insightsOpen ? 'true' : 'false')
    toggle.setAttribute('aria-label', insightsOpen ? '收起洞察带' : '展开洞察带')
    toggle.textContent = insightsOpen ? '▾ 洞察' : '▸ 洞察'
    toggle.addEventListener('click', toggleInsights)
    band.appendChild(toggle)
    const grid = buildInsights(board)
    if (insightsOpen) {
      for (const group of Array.from(grid.children)) {band.appendChild(group)}
      return band
    }
    const summary = withTestId(el('span', 'insight-head insight-summary'), 'insights-summary')
    for (const group of Array.from(grid.children) as HTMLElement[]) {
      const label = (group.querySelector('.insight-label')?.textContent ?? '').trim()
      const reading = (group.querySelector('.insight-head')?.textContent ?? '').trim()
      const slug = (group.getAttribute('data-testid') ?? '').replace(/^insight-/, '')
      const name = el('span', 'insight-label')
      name.textContent = label
      const cell = withTestId(el('span', 'insight-summary-cell'), `insights-summary-${slug}`)
      cell.textContent = reading
      cell.setAttribute('title', group.getAttribute('title') ?? label)
      summary.append(name, cell)
    }
    band.appendChild(summary)
    return band
  }

  const buildInsights = (board: ReturnType<typeof projectBoard>): HTMLElement => {
    const wrap = withTestId(el('div', 'insights'), 'insights')
    const visible = visibleLaneCards(board)
    wrap.append(
      buildFailureInsight(visible),
      buildStarvationInsight(board),
      buildThroughputInsight(board, visible),
      buildBaseInsight(),
      buildCommandInsight()
    )
    return wrap
  }

  return buildInsightBand(board)
}
