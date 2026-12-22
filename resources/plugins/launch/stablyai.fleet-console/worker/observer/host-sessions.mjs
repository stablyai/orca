/**
 * F-724 第 1 轮：宿主本机活跃会话 → 快照可选字段 `hostSessions` 的纯投影。
 *
 * 独立模块（不堆进 observer.mjs）：判重与截断是「静默回归代价高」的那一段（PRD §2.2/§2.3），
 * 单测直接打这里的纯函数即可，不需要拉起整个 observer。
 *
 * 口径（PRD §2.1/§2.2）：
 * - 通道只有 host call `agent.listSessions`（host API ≥1.9 / history:read / worker-only，
 *   wrapper 见 worker/host/orca-host.mjs 的 host.agent.listSessions），它**只列本机 local 宿主**
 *   的会话：SSH / WSL / paired `runtime:` 宿主的 workspace 永不匹配。本模块只出数，文案归第 2 轮。
 * - 未纳管 = `running === true` 且 sessionId 不在「已纳管集合」里。已纳管集合由调用方按
 *   observer 的 eventSessionId 口径（只认 kind='launched' 且过 D84 闸门）算好后传进来——
 *   D84 判据刻意留在 observer 与调度器同源那份里，本模块不复制第二份，也不 import observer。
 * - 只按 sessionId 精确匹配，不做标题 / 分支模糊匹配。
 * - 三态由调用方保证：本模块只在「确实读到了一页」时被调用，读不到就不该产出 `{ items: [] }`。
 */

/** 快照字段条数上限（PRD §2.3：超出置 truncated，也是 256KiB 预算的护栏）。 */
export const HOST_SESSIONS_MAX = 20

/**
 * 向宿主要多少条原始会话。`limit` 合法域 1..200（host 侧 PLUGIN_AGENT_SESSION_LIST_LIMIT = 200，
 * 与 worker/host/usage.mjs 的 AGENT_SESSION_LIST_LIMIT 同一页大小）：running / 已纳管过滤是**读回来之后**
 * 做的，池子取满一页才不会把「还有未纳管会话」读成「没有」。
 */
export const HOST_SESSIONS_SCAN_LIMIT = 200

/** title 上限：会话标题来自宿主，快照要留给任务数组（同 HOST_ISSUE_MESSAGE_MAX 的护栏思路）。 */
export const HOST_SESSION_TITLE_MAX = 120

/** 只读文本清洗：非空字符串留原值，其余（null / 脏值 / 空串）一律 null =「宿主没给」。 */
function asText(value, max) {
  if (typeof value !== 'string' || value === '') {return null}
  return max === undefined ? value : value.slice(0, max)
}

/**
 * 宿主给的是 epoch 毫秒（`updatedAt: number`），协议里的时间一律 ISO 字符串
 * （shared/fleet-store-contract.mjs 文件头）。取不到有效时刻 → null（排到最后，不虚报新鲜度）。
 * @param {unknown} value
 * @returns {{ iso: string|null, ms: number|null }}
 */
function updatedAtOf(value) {
  const direct = typeof value === 'number' ? value : Number.NaN
  const ms = Number.isFinite(direct) ? direct : Date.parse(typeof value === 'string' ? value : '')
  if (!Number.isFinite(ms) || ms < 0) {return { iso: null, ms: null }}
  return { iso: new Date(ms).toISOString(), ms }
}

/**
 * 校验 `agent.listSessions` 的返回形状并归一成本模块的行。
 * 形状不对（不是 `{ sessions: [...] }`）→ null =「没读到」，交给调用方按读失败处理
 * （字段整体缺省 + 审计），**绝不**退化成空数组。
 * 无 sessionId 的行丢掉：那条既判不了重也上不了带，留着只会挤掉真会话。
 * @param {unknown} result host.agent.listSessions 的原始返回
 * @returns {Array<{ sessionId: string, agent: string|null, title: string|null,
 *   branch: string|null, updatedAt: string|null, updatedAtMs: number|null, running: boolean }>|null}
 */
export function hostSessionRowsOf(result) {
  const sessions = /** @type {{ sessions?: unknown }|null} */ (result)?.sessions
  if (!Array.isArray(sessions)) {return null}
  const rows = []
  for (const session of sessions) {
    if (!session || typeof session !== 'object') {continue}
    const sessionId = /** @type {{ sessionId?: unknown }} */ (session).sessionId
    if (typeof sessionId !== 'string' || sessionId === '') {continue}
    const { iso, ms } = updatedAtOf(/** @type {{ updatedAt?: unknown }} */ (session).updatedAt)
    rows.push({
      sessionId,
      agent: asText(/** @type {{ agent?: unknown }} */ (session).agent),
      title: asText(/** @type {{ title?: unknown }} */ (session).title, HOST_SESSION_TITLE_MAX),
      branch: asText(/** @type {{ branch?: unknown }} */ (session).branch),
      updatedAt: iso,
      updatedAtMs: ms,
      running: /** @type {{ running?: unknown }} */ (session).running === true
    })
  }
  return rows
}

/**
 * 未纳管活跃会话读数（PRD §2.3 的形状）：running 过滤 → 已纳管过滤 → updatedAt 倒序 → 截断。
 * 时间取不到的行排到最后（null 不参与「谁更新」的比较）。
 * @param {Array<ReturnType<typeof hostSessionRowsOf>[number]>|null} rows hostSessionRowsOf 的行
 * @param {Set<string>} managedSessionIds 已纳管锚点集合（observer 按 eventSessionId 口径算好）
 * @returns {{ items: Array<{ sessionId: string, agent: string|null, title: string|null,
 *   branch: string|null, updatedAt: string|null }>, truncated: boolean }}
 */
export function unmanagedSessionsOf(rows, managedSessionIds) {
  if (!Array.isArray(rows)) {return { items: [], truncated: false }}
  const unmanaged = rows.filter((row) => row.running && !managedSessionIds.has(row.sessionId))
  const sorted = [...unmanaged].sort((a, b) => {
    if (a.updatedAtMs === b.updatedAtMs) {return 0}
    if (a.updatedAtMs === null) {return 1}
    if (b.updatedAtMs === null) {return -1}
    return b.updatedAtMs - a.updatedAtMs
  })
  return {
    items: sorted.slice(0, HOST_SESSIONS_MAX).map((row) => ({
      sessionId: row.sessionId,
      agent: row.agent,
      title: row.title,
      branch: row.branch,
      updatedAt: row.updatedAt
    })),
    truncated: unmanaged.length > HOST_SESSIONS_MAX
  }
}
