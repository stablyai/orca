/**
 * F-401 变更概要（`change_summary`）产物：任务落到 wait_review 时，把「分支自己的提交标题 +
 * 看板已在用的 diffStat」压成一条归档事件写进时间线。
 *
 * 为什么在 observer 轮询里做而不是在状态迁移处：running→wait_review 发生在
 * `worker/scheduler/fleet-scheduler.mjs`，那里只有迁移语义、拿不到 diffStat（diffStat 是快照层
 * 现算的，见 observer.diffStatFor），概要要与看板那行统计同源才有意义。写一次 + 失败按 TTL 重试，
 * 所以轮询触发等价于「迁移时触发」，重启后也不会重复写（已存在的事件从库里读得到）。
 *
 * D36 有界刷新：真机 T-95 在 running→wait_review 之后 94 秒才 git commit，概要卡在「0 个提交」且
 * 永不刷新，评审面与分支不一致。所以「最新一条概要 commitCount 恰为 0 且无 diffStat」时重新进候选，
 * 但受三道护栏：每任务最多 CHANGE_SUMMARY_MAX_REVISIONS 条概要、两次采集间隔不小于 refreshTtlMs、
 * 每轮 spawn 预算 limit 口径不变。拿到过提交的概要仍旧写一次即止，绝不每轮打 git。
 *
 * 设计约束（与 git-diff.mjs / git-diffstat.mjs 同套）：
 * - `git log --pretty=%s --no-merges <base>..HEAD`：两点不是三点——三点（`base...HEAD`）在 log 语义下
 *   会把 base 侧自己的提交也算进来，那不是本分支的变更。参数数组、不走 shell，cwd = worktree 绝对路径。
 * - base 沿用「必须是任务记录的干净 rev」规则，绝不猜 HEAD~1（证据采集式猜测，禁止）。
 * - 任何失败（闸门关闭 / 缺 worktreePath / 缺 base / git 非零退出 / 超时）都返回 null 并跳过本轮，
 *   绝不抛错、也绝不写「取不到」的占位事件——概要缺失比时间线里多一条垃圾好。
 * - PRD §4 隔离：这是第 4 个 worker 直连 git 点，复用同一把 `allowLocalDirectGit` 闸门
 *   （direct-git-policy.mjs 头部的「三个点」清单待闸门侧收口时补一行）。
 *
 * D39 脏改动可见性：概要此前只回答「分支上提交了什么」，而 `failed` 是终态、agent 死在提交之前是
 * 常态（取证见审计 §37：重派不会复用也不会删同名残留，宿主给它加 `-N` 后缀另开一个目录与分支，
 * 于是上一轮那份没提交的活留在一个**库里已经没有记录指向**的目录里）。概要把它读成「0 个提交」
 * 就是假阴性。现在概要额外跑一次 `git status --porcelain`（读法见 git-diff.mjs 的
 * createWorktreeDirtyProbe），把 `dirtyFiles` / `uncommitted` 如实带进 payload，并在头行写明
 * 「另有 N 个未提交改动」——text 是唯一能穿过投影层（observer 只搬 payload.text，payload 其它键
 * 在 TaskEventView 处被丢掉）到达看板的通道，所以数量必须写进 text，不能只放字段。
 * 候选状态从「只有 wait_review」扩到 wait_review + failed：failed 只补一次（终态工作树不会自己变），
 * 且 wait_review 先吃 spawn 预算，D36 的刷新优先级不变。
 *
 * D48：概要读的那一次 status 现在带 `--untracked-files=all`（旗标与计数上限都来自 git-diff.mjs，
 * 与 diff/salvage 同一把尺）。真机 EV 5226 写的「未跟踪 1」实际是 14 个文件——默认 `-u=normal`
 * 把整棵未跟踪目录折成一行，于是「脏改动规模」少报一个数量级。摊开后条数可能爆炸，所以计数到
 * `DIRTY_FILE_COUNT_MAX` 即停并在正文里写成「至少 N（计数截断于 M）」：概要报出的数与实际文件数
 * 的关系必须能从文本本身读出来，不能拿折叠值或下界冒充精确值。
 */

import { execFile as execFileCallback } from 'node:child_process'
import { promisify } from 'node:util'

import { defaultDirectGitPolicy } from './direct-git-policy.mjs'
import { createWorktreeDirtyProbe } from './git-diff.mjs'

/** 归档事件的 kind（fleet.why 合并全部 kind，抽屉自动显示；编辑器标签见 board 的 EVENT_KIND_LABELS）。 */
export const CHANGE_SUMMARY_EVENT_KIND = 'change_summary'
/** 进概要的提交标题条数上限，超出的折叠成一行计数（事件文本要塞得进抽屉）。 */
export const CHANGE_SUMMARY_COMMIT_MAX = 50
/** 单条提交标题的字符上限。 */
export const CHANGE_SUMMARY_SUBJECT_MAX_CHARS = 200
/** 单次 git log 的超时上限（毫秒）。 */
export const DEFAULT_COMMIT_LOG_TIMEOUT_MS = 5000
/** execFile 输出缓冲上限：50 条标题远用不完，留量只为异常仓库不被默认 1MiB 截断。 */
const COMMIT_LOG_MAX_BUFFER = 256 * 1024
/** 一轮轮询最多为几个任务现算概要（git spawn 的预算闸门）。 */
export const CHANGE_SUMMARY_POLL_LIMIT = 4
/** 取不到提交时的重试冷却（毫秒），避免每轮轮询都 spawn 一次 git。 */
export const CHANGE_SUMMARY_FAILURE_TTL_MS = 60_000
/** D36：一个任务最多留几条 change_summary 概要（初稿算 revision 1，即首稿之后至多再刷新 2 次）。 */
export const CHANGE_SUMMARY_MAX_REVISIONS = 3
/**
 * D36：两次刷新采集之间的最小间隔（毫秒）。与 CHANGE_SUMMARY_FAILURE_TTL_MS 是两件事——
 * 那条管「git 读不到」，这条管「读到了但分支还没提交」，各用各的状态位，别合并。
 */
export const CHANGE_SUMMARY_REFRESH_TTL_MS = 5 * 60_000
/**
 * D39：概要的候选状态。failed 进候选不是让它变得可评审，而是让「failed + 脏工作树」这件事
 * 至少在时间线上留下一条读数——否则看板上这个任务与「什么都没干」无法区分。
 * 顺序即优先级：wait_review 先占 spawn 预算（D36 的刷新不能被 failed 挤掉）。
 */
export const CHANGE_SUMMARY_STATUSES = ['wait_review', 'failed']
/**
 * D39：终态（failed）任务读不到 git 时的冷却。默认那条 60s 是给「还没提交、待会儿再看」的
 * running/wait_review 用的；failed 的工作树不会自己变，按 30 分钟重试一次即可——现网 34 条
 * failed 里 10 条的工作树目录已经不在，60s 一轮会把每轮 4 个的 spawn 预算全烧在死路径上。
 */
export const CHANGE_SUMMARY_TERMINAL_RETRY_TTL_MS = 30 * 60_000

const defaultExecFile = promisify(execFileCallback)

/**
 * 创建「分支提交标题」读取器（与 createGitDiffStat 同签名风格：注入即可测，生产不注入也能跑）。
 * @param {{ execFile?: (file: string, args: string[], options?: object) => Promise<{ stdout: string }>,
 *   timeoutMs?: number, directGit?: { isEnabled: () => Promise<boolean> } }} [options]
 * @returns {(input: { worktreePath?: string|null, base?: string|null }) => Promise<string[]|null>}
 *   成功 → 提交标题数组（新→旧，可能为空 = 分支没有自己的提交）；任何失败 → null。
 */
export function createCommitSubjects({
  execFile = defaultExecFile,
  timeoutMs = DEFAULT_COMMIT_LOG_TIMEOUT_MS,
  directGit = defaultDirectGitPolicy
} = {}) {
  if (typeof execFile !== 'function') {
    throw new TypeError('createCommitSubjects: execFile 必须是函数')
  }
  if (typeof directGit?.isEnabled !== 'function') {
    throw new TypeError('createCommitSubjects: directGit 必须有 isEnabled')
  }
  return async function getCommitSubjects({ worktreePath, base } = {}) {
    // 闸门先于参数校验：关掉的是一条通道，不是这一行的数据问题。
    if (!(await directGit.isEnabled())) {return null}
    const cwd = typeof worktreePath === 'string' ? worktreePath.trim() : ''
    if (cwd === '') {return null}
    if (typeof base !== 'string' || base.trim() === '' || base.startsWith('-') || /\s/.test(base)) {
      return null
    }
    try {
      const result = await execFile('git', ['log', '--pretty=%s', '--no-merges', `${base}..HEAD`], {
        cwd,
        timeout: timeoutMs,
        maxBuffer: COMMIT_LOG_MAX_BUFFER,
        windowsHide: true
      })
      const stdout = typeof result?.stdout === 'string' ? result.stdout : ''
      return stdout
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line !== '')
    } catch {
      return null
    }
  }
}

/**
 * 概要正文（人话一行 + 提交要点）。纯函数，便于把「写事件」与「拼文本」分开测。
 * D39：`dirty` 是 parsePorcelainStatus 的形状（或 null = 读不到）。有脏改动时头行追加
 * 「· 另有 N 个未提交改动」，并在提交清单**之前**插一行明细——投影层只保留前 512 字符
 * （observer 的 EVENT_VIEW_TEXT_MAX），提交标题一多就会把脏改动挤到看不见的地方。
 * D48：`dirty.truncated` 为真时 N 是**下界**（计数在 truncatedAt 处停了），两处数字都写成
 * 「至少 N」并点明截断——概要正文里报出的数必须与实际文件数的关系可辨，不能拿下界冒充实数。
 * @param {{ commits?: string[]|null, diffStat?: string|null, base?: string|null,
 *   dirty?: { total: number, staged?: number, unstaged?: number, untracked?: number,
 *     truncated?: boolean, truncatedAt?: number }|null }} input
 * @returns {string}
 */
export function buildChangeSummary({
  commits = [],
  diffStat = null,
  base = null,
  dirty = null
} = {}) {
  const subjects = Array.isArray(commits) ? commits : []
  const dirtyTotal = typeof dirty?.total === 'number' && dirty.total > 0 ? dirty.total : 0
  const cut = dirty?.truncated === true
  const dirtyLabel = cut
    ? `至少 ${dirtyTotal}（计数截断于 ${dirty.truncatedAt ?? dirtyTotal}）`
    : `${dirtyTotal}`
  const head =
    `变更概要：${subjects.length} 个提交 · ${diffStat ? diffStat : '无改动统计'}${base ? `（相对 ${base}）` : '' 
    }${dirtyTotal > 0 ? ` · 另有 ${dirtyLabel} 个未提交改动` : ''}`
  const lines = []
  if (dirtyTotal > 0) {
    lines.push(
      `- 工作树 ${dirtyLabel} 项未提交（已暂存 ${dirty.staged ?? 0} · 未 add ${dirty.unstaged ?? 0} · 未跟踪 ${dirty.untracked ?? 0}）：不在上面的提交数与 diff 里`
    )
  }
  const shown = subjects.slice(0, CHANGE_SUMMARY_COMMIT_MAX).map((subject) => {
    const text = String(subject)
    return `- ${text.length > CHANGE_SUMMARY_SUBJECT_MAX_CHARS ? `${text.slice(0, CHANGE_SUMMARY_SUBJECT_MAX_CHARS)}…` : text}`
  })
  lines.push(...shown)
  if (subjects.length > shown.length) {
    lines.push(`…（另有 ${subjects.length - shown.length} 个提交未列出）`)
  }
  return lines.length === 0 ? head : `${head}\n${lines.join('\n')}`
}

/**
 * 判断一条已有概要算不算「终稿」——终稿永不再采集（老纪律：避免每轮打 git）。
 * 只认真正读到过内容的形状：commitCount 为正数，或 diffStat 非空 → 终稿。
 * commitCount 恰为 0 且没有 diffStat → 很可能就是 D36 的「收口时分支还没提交」，允许有界刷新。
 * 字段缺失/类型不对（老库、测试替身、被截断的 payload）一律按终稿处理：读不懂就不刷，
 * 宁可少一条概要，也不能把 spawn 预算变成每轮空转。
 * D39：`status === 'failed'` 时再多一条判据——payload 里已经有 `dirtyFiles` 读数就算终稿。
 * 终态任务的提交与工作树都不会再变，读过一次即完整；不加这条，「0 提交 + 脏」的 failed 概要
 * 会被 D36 的刷新规则反复重采（同一棵树采三次得到三条一模一样的概要）。
 * @param {object|null|undefined} payload
 * @param {string|null} [status] 任务当前状态（缺省按非终态处理，保持 D36 原语义）
 * @returns {boolean}
 */
export function changeSummaryLooksSettled(payload, status = null) {
  const row = payload !== null && typeof payload === 'object' ? payload : {}
  if (status === 'failed' && typeof row.dirtyFiles === 'number') {return true}
  const count =
    typeof row.commitCount === 'number' && Number.isFinite(row.commitCount) ? row.commitCount : null
  if (count === null) {return true}
  const hasDiffStat = typeof row.diffStat === 'string' && row.diffStat.trim() !== ''
  return count > 0 || hasDiffStat
}

/**
 * 刷新冷却的锚点 = 已知的「上次采集时刻」里较新的那个：库里最新那条概要的 `at`（重启后依旧有效）
 * 与内存里记的写入时刻（假 store 可能不带 at，或列表还没同步到刚写的那条）。两者皆无 → null。
 * @param {{ at?: unknown }} event
 * @param {number|undefined} remembered
 * @returns {number|null}
 */
function refreshAnchorMs(event, remembered) {
  const parsed = Date.parse(typeof event?.at === 'string' ? event.at : '')
  const fromEvent = Number.isFinite(parsed) ? parsed : null
  const fromMemory = typeof remembered === 'number' ? remembered : null
  if (fromEvent !== null && fromMemory !== null) {return Math.max(fromEvent, fromMemory)}
  return fromEvent ?? fromMemory
}

/**
 * 创建概要归档器（observer.pollNow 每轮调一次）。候选 = CHANGE_SUMMARY_STATUSES（D39 起含 failed）。
 * @param {{ store: { listTasks: (filter?: object) => Promise<object[]>,
 *   listEvents?: (taskId: string) => Promise<Array<{ kind: string, payload?: object|null, at?: string }>>,
 *   appendEvent?: (taskId: string, kind: string, payload: object, opts?: object) => Promise<unknown> },
 *   collectCommits: (input: { worktreePath: string, base: string }) => Promise<string[]|null>,
 *   getDiffStat?: ((input: { worktreePath?: string|null, base?: string|null }) => Promise<string|null>)|null,
 *   collectDirty?: (input: { worktreePath: string }) => Promise<{ total: number }|null>,
 *   now?: () => number, limit?: number, failureTtlMs?: number, refreshTtlMs?: number,
 *   terminalRetryTtlMs?: number, maxRevisions?: number }} input
 * @returns {() => Promise<{ candidates: number, attempted: number, archived: number }>}
 */
export function createChangeSummaryArchiver(input) {
  const store = input?.store
  if (!store || typeof store.listTasks !== 'function') {
    throw new TypeError('createChangeSummaryArchiver: 需要 store（至少 listTasks）')
  }
  if (typeof input.collectCommits !== 'function') {
    throw new TypeError('createChangeSummaryArchiver: 需要 collectCommits')
  }
  if (input.collectDirty !== undefined && typeof input.collectDirty !== 'function') {
    throw new TypeError('createChangeSummaryArchiver: collectDirty 必须是函数')
  }
  const getDiffStat = input.getDiffStat ?? null
  const collectDirty = input.collectDirty ?? createWorktreeDirtyProbe()
  const now = input.now ?? (() => Date.now())
  const limit = input.limit ?? CHANGE_SUMMARY_POLL_LIMIT
  const failureTtlMs = input.failureTtlMs ?? CHANGE_SUMMARY_FAILURE_TTL_MS
  const terminalRetryTtlMs = input.terminalRetryTtlMs ?? CHANGE_SUMMARY_TERMINAL_RETRY_TTL_MS
  const refreshTtlMs = input.refreshTtlMs ?? CHANGE_SUMMARY_REFRESH_TTL_MS
  const maxRevisions = input.maxRevisions ?? CHANGE_SUMMARY_MAX_REVISIONS
  /** @type {Map<string, number>} taskId → 上次取不到提交的时间戳（冷却期内不再 spawn git）。 */
  const failedAt = new Map()
  /** @type {Map<string, number>} taskId → 上次写出一条概要的时间戳（D36 刷新冷却，与 failedAt 无关）。 */
  const collectedAt = new Map()

  return async function archiveChangeSummaries() {
    const out = { candidates: 0, attempted: 0, archived: 0 }
    /** @type {Map<string, object>} 按 id 去重、按 CHANGE_SUMMARY_STATUSES 的优先级保序。 */
    const byId = new Map()
    for (const status of CHANGE_SUMMARY_STATUSES) {
      let rows = []
      try {
        rows = (await store.listTasks({ status })) ?? []
      } catch {
        continue
      }
      for (const row of Array.isArray(rows) ? rows : []) {
        if (!row || byId.has(row.id)) {continue}
        byId.set(row.id, row)
      }
    }
    for (const row of byId.values()) {
      // 假 store 可能忽略 status 过滤：自己再判一次，绝不把别的状态的任务写进概要。
      if (!CHANGE_SUMMARY_STATUSES.includes(row.status)) {continue}
      const terminal = row.status === 'failed'
      out.candidates += 1
      const worktreePath = typeof row.worktreePath === 'string' ? row.worktreePath.trim() : ''
      const base = typeof row.base === 'string' ? row.base.trim() : ''
      if (worktreePath === '' || base === '') {continue}
      // 本轮 spawn 预算用尽：继续把候选数点完（观测口径是「多少任务想要概要」），但不再碰 git。
      if (out.attempted >= limit) {continue}
      let events = []
      try {
        events = (await store.listEvents?.(row.id)) ?? []
      } catch {
        events = []
      }
      const summaries = events.filter((event) => event?.kind === CHANGE_SUMMARY_EVENT_KIND)
      // listEvents 是旧→新，最后一条才是当前评审面上生效的那份概要。
      const latest = summaries.at(-1) ?? null
      if (latest !== null) {
        if (changeSummaryLooksSettled(latest.payload, row.status)) {continue}
        if (summaries.length >= maxRevisions) {continue}
        const anchor = refreshAnchorMs(latest, collectedAt.get(row.id))
        if (anchor !== null && now() - anchor < refreshTtlMs) {continue}
      }
      // 没派发过（无 launched 事件）的任务到不了评审态，理论上不存在；真出现就跳过，不猜基线。
      let runId = null
      let launched = false
      for (const event of events) {
        if (event?.kind !== 'launched') {continue}
        launched = true
        // 归属只认 run_id **列**：payload.runId 是 orca 工作区 id（续跑契约），两空间不许互换，缺列写 null 不兜底。
        runId = event.runId ?? runId
      }
      if (!launched) {continue}
      const cooled = failedAt.get(row.id)
      const cooldownMs = terminal ? terminalRetryTtlMs : failureTtlMs
      if (cooled !== undefined && now() - cooled < cooldownMs) {continue}
      out.attempted += 1
      const commits = await input.collectCommits({ worktreePath, base })
      if (commits === null) {
        failedAt.set(row.id, now())
        continue
      }
      failedAt.delete(row.id)
      const diffStat = getDiffStat ? await getDiffStat({ worktreePath, base }) : null
      // 脏改动读不到（目录已不存在是现网最常见的一种）不挡概要落库：少两个字段，不多写占位。
      const dirty = await collectDirty({ worktreePath })
      const text = buildChangeSummary({ commits, diffStat, base, dirty })
      // D36：payload 只**增** revision（从 1 递增）与 refreshed（仅刷新条目带）两个可选键，
      // kind 与既有字段一律不动——库里几百条旧事件，读侧（时间线/why 链）按时间全量渲染、不按 kind 去重。
      // D39：再增 dirtyFiles / uncommitted 两个可选键（读不到时整对缺席，0 与「不知道」必须能分开）。
      const revision = summaries.length + 1
      const refreshed = summaries.length > 0
      try {
        await store.appendEvent?.(
          row.id,
          CHANGE_SUMMARY_EVENT_KIND,
          {
            text,
            commits,
            commitCount: commits.length,
            diffStat: diffStat ?? null,
            base,
            revision,
            ...(dirty !== null
              ? {
                  dirtyFiles: dirty.total,
                  uncommitted: dirty.total > 0,
                  // D48：只在真的截断时带这个键——缺了就是精确读数（与 dirtyTruncated 同源）。
                  ...(dirty.truncated === true ? { dirtyTruncated: true } : {})
                }
              : {}),
            ...(refreshed ? { refreshed: true } : {})
          },
          { runId }
        )
        collectedAt.set(row.id, now())
        out.archived += 1
      } catch {
        // 事件通道失败不影响快照（同 observer 其它写入的口径），下一轮冷却后重试。
        failedAt.set(row.id, now())
      }
    }
    return out
  }
}
