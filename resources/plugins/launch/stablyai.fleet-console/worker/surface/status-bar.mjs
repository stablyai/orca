/**
 * F-505 状态栏同步（worker → statusBar.update）。
 *
 * 宿主事实（orca src 证据）：
 * - host call `statusBar.update`，params `{ id, text?, icon?, tone?, tooltip?, visible? }`，
 *   result `{ ok: true }`；无独立 capability（scope=plugin-private），但 id 必须是本插件
 *   `contributes.statusBarItems` 声明过的项，否则 `invalid_params`
 *   （main/plugins/workers/host-api/plugin-host-status-bar-method-bindings.ts:13-28、
 *   shared/plugins/workers/plugin-host-api-status-bar.ts、
 *   shared/plugins/contributions/plugin-status-bar-item-contribution.ts）。
 * - tone 是合法颜色参数（neutral|accent|success|warning|danger），告警直接用 tone:'warning'，
 *   不需要 ⚠ 前缀兜底（前缀仍保留：灰度主题下 tone 视觉差异有限，字符是双保险）。
 * - text ≤64 字符（PLUGIN_STATUS_BAR_TEXT_MAX_LENGTH），超长宿主直接拒参 → 本地先截。
 *
 * 保活语义（如实评估，写死在这里防止误读）：
 * - 状态栏文本由 worker 驱动 → worker 停了文本就冻结在最后值。宿主侧的保活承诺：
 *   “A plugin with `main` and status bar items has its worker started when it is enabled and
 *   kept running while it stays enabled”（plugin-host-api-status-bar.ts:17-25）——即只要插件
 *   启用且声明了 statusBarItems，worker 常驻，observer 的 poll 会持续把变化推上来；
 * - 真正会丢快照的窗口只有两个：插件被禁用（状态栏项整体隐藏，宿主行为）、Orca 重启
 *   （状态栏回到 manifest 声明的初始文本，worker 重新 activate 后由 main.mjs 的首帧
 *   reflect + panels.handle(fleet.snapshot) 重放覆盖）；
 * - worker 崩溃重启（少见，宿主会拉起）同样靠 activate 重放恢复，本模块不做持久化。
 *
 * 节流：sync(snapshot) 只在「计算出的 patch 与上次不同」时才发 host call（JSON 比对），
 * 复用 observer 的 post 节拍（poll 默认 10s + 动作即时 emit），不另起定时器。
 *
 * 宿主门禁事故（真机缺陷 D5 的可见性）：observer 把 consent_required / capability_denied /
 * not_permitted 投影成 snapshot.hostIssue，本模块把它顶到告警项上（tone:danger + tooltip 给出
 * `orca plugin enable <插件key> --approve`），恢复（字段缺省）后自动回到任务口径。如实说明一个
 * 限制：宿主的门禁是**按方法逐个过闸**的（plugin-capability-gate.ts:38-71），consent_required
 * 意味着 statusBar.update 自己也会被拒——事故窗口里这条 patch 发不出去，靠「失败回滚去重键」
 * 每轮重试（10s 一条，不是刷屏）；capability_denied/not_permitted 只挡缺权限的那条通道时，
 * 状态栏照常可见。通知侧另有恢复后补发的兜底（见 notifications.mjs）。
 */

import { SLOT_STATUSES } from '../../shared/fleet-core.mjs'

/** manifest statusBarItems 的两项 id（orca-plugin.json 里必须同名声明，否则 update 报 invalid_params）。 */
export const STATUS_BAR_ITEMS = Object.freeze({ running: 'fleet-running', alert: 'fleet-alert' })

/** 宿主 text 字段上限（plugin-status-bar-item-contribution.ts:13）。 */
export const STATUS_BAR_TEXT_MAX = 64

/** 宿主 tooltip 字段上限（plugin-status-bar-item-contribution.ts:14）。 */
export const STATUS_BAR_TOOLTIP_MAX = 256

/** 宿主门禁事故的告警级别：比任务告警（warning）高一档，且必须先被看到。 */
export const HOST_ISSUE_TONE = 'danger'

/** hostIssue.code → 人话短语（短语也进 text，所以取 ≤10 字的短形式）。 */
const HOST_ISSUE_PHRASES = {
  consent_required: '宿主授权失效',
  capability_denied: '能力未授权',
  not_permitted: '调用不被允许'
}

const clamp = (text) =>
  typeof text === 'string' ? text.slice(0, STATUS_BAR_TEXT_MAX) : String(text ?? '')

const clampTooltip = (text) =>
  typeof text === 'string' ? text.slice(0, STATUS_BAR_TOOLTIP_MAX) : String(text ?? '')

/**
 * 并发占用（与 src/mini-projection.mjs miniCapacity、editor board meter 同口径）：
 * used = SLOT_STATUSES（running + wait_review）计数的任务；cap = min(globalCap, Σ projects.limit)。
 * @param {object|null|undefined} snapshot FleetSnapshot
 * @returns {{ used: number, cap: number, label: string }}
 */
export function statusPulse(snapshot) {
  const tasks = Array.isArray(snapshot?.tasks) ? snapshot.tasks : []
  const projects = Array.isArray(snapshot?.projects) ? snapshot.projects : []
  const used = tasks.filter((task) => SLOT_STATUSES.includes(task?.status)).length
  // 逐字对齐 editor/board-projection.mjs:102-115（含「非法 limit 只挡非 number」的宽容口径），
  // status-bar.test.mjs 用 src/mini-projection.mjs 的 miniCapacity 对拍钉死这个一致性。
  const projectCap = projects.reduce(
    (sum, project) => sum + (typeof project?.limit === 'number' ? project.limit : 0),
    0
  )
  const globalCap = snapshot?.globalCap
  const globalCapValid =
    typeof globalCap === 'number' && Number.isFinite(globalCap) && globalCap > 0
  const cap = globalCapValid ? Math.min(globalCap, projectCap) : projectCap
  return { used, cap, label: clamp(`运行中 ${used} / 名额 ${cap}`) }
}

/**
 * 告警计数（口径同 mini-projection headerBadge：needs_you lane = pending_approval/paused，
 * review lane = wait_review）。两者皆 0 → 不告警。
 * @param {object|null|undefined} snapshot
 * @returns {{ alert: number, review: number, text: string, tone: string }}
 */
export function statusAlert(snapshot) {
  const tasks = Array.isArray(snapshot?.tasks) ? snapshot.tasks : []
  const review = tasks.filter((task) => task?.lane === 'review').length
  const needs = tasks.filter((task) => task?.lane === 'needs_you').length
  const alert = review + needs
  return {
    alert,
    review,
    needs,
    text: clamp(`⚠ 待审 ${review} · 需你 ${needs}`),
    tone: 'warning'
  }
}

/**
 * 宿主门禁事故的告警升级（observer 投影的 snapshot.hostIssue → 「需要你处理」级别）。
 * 口径：宿主拒绝插件的宿主调用时，看板/观察者/派发全废，任务计数不再可信，所以这条告警
 * **压过**任务告警（review/needs），tone 用 danger（合法值见 orca
 * src/shared/plugins/declarative/plugin-declarative-prop-schemas.ts:23-29）。
 * tooltip（≤256，PLUGIN_STATUS_BAR_TOOLTIP_MAX_LENGTH）说清「宿主侧动作，不是任务失败」+ 放行命令。
 * @param {object|null|undefined} snapshot
 * @returns {{ code: string, text: string, tone: string, tooltip: string }|null}
 */
export function statusHostIssue(snapshot) {
  const issue = snapshot?.hostIssue
  if (issue === null || typeof issue !== 'object') {return null}
  const code = typeof issue.code === 'string' && issue.code !== '' ? issue.code : ''
  if (code === '') {return null}
  const phrase = HOST_ISSUE_PHRASES[code] ?? '宿主调用被拒'
  const tooltip =
    `插件对 Orca 宿主的调用被拒（${code}：${phrase}），看板数据、观察者投影与派发在此期间静默失效。` +
    '这是宿主侧的授权动作，不是任务失败——请执行 orca plugin enable <插件key> --approve 重新放行，' +
    '或在看板「插件」设置里重新批准。'
  return {
    code,
    text: clamp(`⚠ 需你处理：${phrase}`),
    tone: HOST_ISSUE_TONE,
    tooltip: clampTooltip(tooltip)
  }
}

/**
 * 一次快照对应的两条 patch（纯函数，测试钉死形状）。
 * 告警项优先级：宿主门禁事故（danger，带 tooltip）> 任务待审/需你（warning）> 隐藏。
 * hostIssue 字段整体缺省即「事故已恢复」，告警项自动回到任务口径（或隐藏），不会留一条永久红色。
 * @param {object|null|undefined} snapshot
 * @returns {Array<{ id: string, patch: object }>}
 */
export function statusBarPatches(snapshot) {
  const pulse = statusPulse(snapshot)
  const warn = statusAlert(snapshot)
  const host = statusHostIssue(snapshot)
  const attention = host !== null || warn.alert > 0
  return [
    {
      id: STATUS_BAR_ITEMS.running,
      patch: { text: pulse.label, tone: attention ? 'accent' : 'neutral' }
    },
    host !== null
      ? {
          id: STATUS_BAR_ITEMS.alert,
          patch: { visible: true, text: host.text, tone: host.tone, tooltip: host.tooltip }
        }
      : warn.alert > 0
        ? { id: STATUS_BAR_ITEMS.alert, patch: { visible: true, text: warn.text, tone: warn.tone } }
        : { id: STATUS_BAR_ITEMS.alert, patch: { visible: false } }
  ]
}

/**
 * 状态栏同步器：patch 去重后逐条 `statusBar.update`。任何 host call 失败都吞掉并计数
 * （状态栏是展示面，绝不把错误漏给 observer 的 post 链路）。
 * @param {{ call: ((method: string, params: unknown) => Promise<unknown>)|null }} deps
 *   call = 带 feature 探测的 host.call（main.mjs 注入；null = 宿主不支持，sync 恒 no-op）。
 */
export function createStatusBarSync({ call }) {
  /** @type {Map<string, string>} itemId → 上次已发送 patch 的 JSON */
  const sent = new Map()
  let errors = 0

  /**
   * @param {object|null|undefined} snapshot
   * @returns {Promise<Array<{ id: string, patch: object }>>} 实际发出的 patch（供测试断言；去重时为空数组）
   */
  const sync = async (snapshot) => {
    if (typeof call !== 'function') {return []}
    const outgoing = []
    for (const { id, patch } of statusBarPatches(snapshot)) {
      const key = JSON.stringify(patch)
      if (sent.get(id) === key) {continue}
      sent.set(id, key)
      try {
        await call('statusBar.update', { id, ...patch })
        outgoing.push({ id, patch })
      } catch (error) {
        // 失败回滚去重键：下一次快照还要重试（不能让坏状态永久占位）。
        sent.delete(id)
        errors += 1
        void error
      }
    }
    return outgoing
  }

  return {
    sync,
    /** 已发送记录（测试辅助）。 */
    __sent: () => new Map(sent),
    __errors: () => errors
  }
}
