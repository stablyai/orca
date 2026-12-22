/**
 * F-405 worktree 回收提示（worker 侧的「哪个目录、怎么删」数据源）。
 *
 * 背景：TaskView（shared/fleet-protocol.mjs）只带 worktreeName/branch，不带绝对路径
 * （observer 投影没有该字段），而 store 的 TaskRow 有 `worktreePath`（scheduler 派发后
 * setTaskWorktree 落库）。本模块从 store 行拼回收提示；store 行缺 path 时兜底走
 * `workspace.list` 按 name/branch 匹配补 path。
 *
 * 上游现状：新宿主（≥ terminal.create env 那批提交）已出现 `workspace.remove`
 * （4914227e，见交付报告/环境证据目录），但本插件 engines 地板是 1.4.291、本地
 * .orca/types 尚未包含该方法，自动回收要等接线波次——这里保持**提示层**（文案明说
 * 「插件不会自动回收」），与 src/mini-projection.mjs 的 cleanupHint 口径一致。
 *
 * D53：本模块自己从不拼 git 命令，脏读数复用 worker/host/git-diff.mjs 的
 * createWorktreeDirtyProbe（`-uall` 口径 + 计数上限下界护栏），由 createCleanupSurface 的可选
 * dep `dirtyProbe` 注入。WHY：回收集合含 `done`，而 D46 的抢救在 `done` 关门——这段提示是
 * done 任务唯一的「里面有没提交的活」出口，读不到就安静地不提，绝不因此报错。
 *
 * D60：D53 让 list() 每个可回收行多 spawn 一次 git status，真机 106 行串行扫出 7.7 秒（审计 §45.4）。
 * 现在汇总路径按 worktreePath 去重 + 有界并发 + 总时间预算；**预算耗尽的行列出「未逐一核查」**，
 * 与「探针失败/闸门关闭 → 不警示」是两种态——后者沿用 D53 的静默退化，前者必须留话，否则
 * 读者以为已经查过且干净，那正是 D53 要修的原始缺陷。
 *
 * F-758：只有**盘上仍在的目录**才算待回收（真机 185 条记录只剩 19 个目录）。list() 与 hintFor() 同
 * 口径走三分账 live/gone/unknown：只有 live 进 count/items，gone 与 unknown 各报各的数，不许静默吞。
 */

import { stat } from 'node:fs/promises'

/** done / failed 之后 worktree 可回收（与 src/mini-projection.mjs RECYCLABLE_STATUSES 同口径；
 *  shared/fleet-core.mjs 是禁改契约文件，这份复制在注释里钉死同步关系，测试两侧对拍）。 */
export const RECYCLABLE_STATUSES = Object.freeze(['done', 'failed'])

/**
 * D60：汇总扫描（fleet.cleanup 无参）的脏读默认并发上限与总时间预算。两者都是 createCleanupSurface
 * 的可选 dep，默认值放在这里而不是 main.mjs——main.mjs 正被 D58/D59 并发改，不占它的行。
 * 取 6 / 800ms 的依据：真机单次探针 17..418ms、均值 146ms（审计 §45.4），88 棵工作树按 6 路并发
 * 在 800ms 内约能读 30 棵，剩下的走「未逐一核查」降级，整趟仍比 7.7 秒快一个数量级。
 */
export const DEFAULT_DIRTY_CONCURRENCY = 6
export const DEFAULT_DIRTY_BUDGET_MS = 800

/** D60：探针在预算内没回来的哨兵值（Symbol 不会与任何探针返回值撞车）。 */
const BUDGET_RACED = Symbol('fleet.cleanup: 脏读预算耗尽')

/** 正整数 dep 归一（非有限数 / ≤0 / 字符串都退回默认，绝不把并发池开成 0 路而静默停摆）。 */
function positiveInt(value, fallback) {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : Number.NaN
  return Number.isFinite(n) && n > 0 ? n : fallback
}

/** 非负整数 dep 归一（0 是合法值：一律不探测，全部按「未逐一核查」出）。 */
function nonNegativeInt(value, fallback) {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : Number.NaN
  return Number.isFinite(n) && n >= 0 ? n : fallback
}

/**
 * D53：未提交改动的警示前缀（`{ total, truncated? }` 来自 worker/host/git-diff.mjs 的
 * createWorktreeDirtyProbe / parsePorcelainStatus）。读数缺失、为 0、形状不对 → null（不警示）。
 * 截断时必须写成下界：`total === 500` 带 `truncated` 的意思是「至少 500」，裸写 500 会被读成精确值。
 * @param {{ total?: number, truncated?: boolean }|null|undefined} dirty
 * @returns {{ total: number, truncated: boolean }|null}
 */
function dirtyCount(dirty) {
  if (dirty === null || dirty === undefined || typeof dirty !== 'object') {return null}
  const total =
    typeof dirty.total === 'number' && Number.isFinite(dirty.total) ? Math.trunc(dirty.total) : 0
  return total > 0 ? { total, truncated: dirty.truncated === true } : null
}

/**
 * D60：「本轮没轮到探测」态的读数形状（只有 list() 会造）。它必须与 `null`（探针失败 / 闸门关闭
 * → 不警示）区分开：未核查的树**留话**，读不到的树沿用旧静默口径。
 * @param {unknown} dirty
 * @returns {{ probed: number, total: number, budgetMs: number }|null}
 */
function uncheckedNote(dirty) {
  if (dirty === null || typeof dirty !== 'object' || dirty.unchecked !== true) {return null}
  const int = (value, fallback) =>
    typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : fallback
  const budgetMs = int(dirty.budgetMs, 0)
  const total = int(dirty.total, 0)
  const probed = Math.min(int(dirty.probed, 0), total)
  return { probed, total, budgetMs }
}

/**
 * store 任务行 → 回收提示文本（无 worktree 线索返回 null）。
 *
 * D53：`dirty` 是可选项，带了且 total>0 就在文案**前面**加未提交警示——回收提示适用集合含
 * `done`，而 D46 的抢救动作在 `done` 是关门的，这一态唯一的出口就是这段提示；不读脏就直接劝人
 * `--force` / 手删目录，等于让未提交的活静默消失且事后无从发现。不传或传 null 时输出逐字等于旧文案
 * （src/mini-projection.mjs 的 cleanupHint 是同口径调用方，不许被波及）。
 * D60：`dirty` 也可以是 `{ unchecked: true, probed, total, budgetMs }`——汇总扫描预算耗尽、这一行
 * 没轮到探测。此时出「未逐一核查」警示（不含任何改动数，因为确实没数），与不警示态一眼可分。
 * @param {{ id?: string, status?: string, worktreeName?: string|null, branch?: string|null,
 *   worktreePath?: string|null }|null|undefined} row
 * @param {{ total?: number, truncated?: boolean }|{ unchecked?: boolean, probed?: number,
 *   total?: number, budgetMs?: number }|null} [dirty] 工作树未提交读数；null = 没读到
 * @returns {string|null}
 */
export function recycleHint(row, dirty = null) {
  const status = row?.status
  if (!row || !RECYCLABLE_STATUSES.includes(status)) {return null}
  const id = String(row.id ?? '')
  const name =
    typeof row.worktreeName === 'string' && row.worktreeName !== '' ? row.worktreeName : null
  const branch = typeof row.branch === 'string' && row.branch !== '' ? row.branch : null
  const path =
    typeof row.worktreePath === 'string' && row.worktreePath.trim() !== ''
      ? row.worktreePath.trim()
      : null
  if (name === null && branch === null && path === null) {return null}
  const label = path ?? name ?? branch
  const how = path !== null ? `git worktree remove "${path}"` : '在 orca 侧栏删除该工作区'
  // 无 path 时探针无从下手：不加警示，也不谎称已经检查过。
  const unchecked = path === null ? null : uncheckedNote(dirty)
  const count = path === null || unchecked !== null ? null : dirtyCount(dirty)
  const warning =
    count === null
      ? unchecked === null
        ? ''
        : `⚠ 该工作树的未提交改动未逐一核查（本轮回收汇总的脏读时间预算 ${unchecked.budgetMs}ms 已用尽，只探测了 ${unchecked.probed}/${unchecked.total} 棵工作树，这一棵没轮到）。删之前先跑 git -C "${path}" status --porcelain --untracked-files=all 自己看一眼。`
      : `⚠ 该工作树有 ${count.truncated ? `≥${count.total} 个未提交改动（读数被上限截断，${count.total} 是下界）` : `${count.total} 个未提交改动`}（口径：git status --porcelain，未跟踪目录按 -uall 展开成文件计数）。删之前先跑 git -C "${path}" status --porcelain --untracked-files=all 看一眼；还有用的话 git -C "${path}" stash 或直接提交，确认没价值再删。`
  const manual =
    count !== null
      ? '（或手动删除目录——会连同上述未提交内容一起丢弃，不可恢复）'
      : unchecked !== null
        ? '（或手动删除目录——这一棵有没有未提交内容没核查过，删前自行确认）'
        : '（或手动删除目录）'
  // D21/A3：区分两类终端——fleet 终端随终态已关；宿主补的裸主终端不在插件白名单，只能随目录删。
  return (
    `${warning}${id} 已结束（${status}）：工作区 ${label} 可回收——${how}${manual}；` +
    '本任务的 fleet 终端已关闭；worktree 自带的主终端（宿主补的裸 PowerShell）插件无权关闭，请随目录一并删除。'
  )
}

/**
 * 回收提示服务（fleet.cleanup 命令 / task-actions 落时间线事件共用）。
 * @param {{ store: { getTask: (id: string) => Promise<object|null>, listTasks?: (filter?: object) => Promise<object[]> },
 *   host?: { workspace?: { list?: (params?: object) => Promise<{ workspaces?: object[] }> } }|null,
 *   dirtyProbe?: ((input: { worktreePath: string }) => Promise<{ total?: number, truncated?: boolean }|null>)|null,
 *   dirtyConcurrency?: number, dirtyBudgetMs?: number, now?: () => number,
 *   statPath?: (path: string) => Promise<{ isDirectory(): boolean }> }} deps
 *   D60：`dirtyConcurrency` / `dirtyBudgetMs` 只约束**汇总路径** list()，缺省用本模块导出的默认值；
 *   `now` 是为测试注入的时钟（生产走 Date.now）；`statPath` 是 F-758 的盘上存在性读法（缺省 fs.stat）。
 *   单任务路径 hintFor() 不受 dirtyConcurrency / dirtyBudgetMs 影响。
 */
export function createCleanupSurface({
  store,
  host = null,
  dirtyProbe = null,
  dirtyConcurrency = DEFAULT_DIRTY_CONCURRENCY,
  dirtyBudgetMs = DEFAULT_DIRTY_BUDGET_MS,
  now = Date.now,
  statPath = stat
}) {
  /** workspace.list 兜底的 path 索引（{ name, branch } → path），一次构建短期缓存。 */
  let workspaceIndex = null
  const concurrency = positiveInt(dirtyConcurrency, DEFAULT_DIRTY_CONCURRENCY)
  const budgetMs = nonNegativeInt(dirtyBudgetMs, DEFAULT_DIRTY_BUDGET_MS)
  const clock = typeof now === 'function' ? now : Date.now

  /** store 行上的 worktreePath（去空白），没有就 null。 */
  function rowPath(row) {
    return typeof row.worktreePath === 'string' && row.worktreePath.trim() !== ''
      ? row.worktreePath.trim()
      : null
  }

  /** 行不带 path 时用 workspace 索引按 name/branch 兜底补绝对路径（补不出还是 null）。 */
  function pathFromIndex(row, index) {
    return (
      (row.worktreeName ? index.get(`name:${row.worktreeName}`) : null) ??
      (row.branch ? index.get(`branch:${row.branch}`) : null) ??
      null
    )
  }

  /** F-758：三分账——live = stat 到目录；gone = 解析到路径却 ENOENT/ENOTDIR 或非目录；unknown = 判不了。 */
  async function livenessOf(path) {
    if (typeof path !== 'string' || path === '') {return 'unknown'}
    try {
      return (await statPath(path)).isDirectory() ? 'live' : 'gone'
    } catch (error) {
      // 只有 ENOENT/ENOTDIR 才是「确认不在」；EACCES/EPERM/… 一律 unknown，两种态不许合并。
      return error?.code === 'ENOENT' || error?.code === 'ENOTDIR' ? 'gone' : 'unknown'
    }
  }

  /** F-758：gone / unknown 态的单任务文案——绝不劝人去删一个不存在、或没核实过的目录。 */
  function livenessHint(row, path, state) {
    const label = String(path ?? row.worktreeName ?? row.branch ?? '')
    const tail =
      state === 'gone'
        ? '已不在盘上，无需回收（任务记录本插件不删）。'
        : '的路径无法核实——回收前自行确认它还在不在盘上。'
    return `${row.id} 已结束（${row.status}）：工作区 ${label} ${tail}`
  }

  /** 一次探针的落地：形状不对 / 抛错 / 闸门关闭一律当「没读到」（null），绝不外抛。 */
  async function settleProbe(worktreePath) {
    try {
      const got = await dirtyProbe({ worktreePath })
      return got !== null && typeof got === 'object' ? got : null
    } catch {
      return null
    }
  }

  /**
   * D60：一趟汇总扫描的脏读——按 worktreePath 去重（同 path 只 spawn 一次）、有界并发、总时间预算。
   * 预算用完就停：剩余 path 连 spawn 都不发，标成未核查（文案带已探测 N/M 与预算值）。
   * 时间预算有两条刹车：每次发车前看 `clock()`，以及和探针本身赛跑的到期信号——后者保证就算
   * 某棵树的 git status 卡到探针自己的 5s 超时，整趟 list() 也不会被拖过预算量级。
   * @param {Array<string|null>} paths
   * @returns {Promise<{ readings: Map<string, object|null>, probed: number, total: number,
   *   budgetMs: number, unchecked: boolean }>}
   */
  async function probeMany(paths) {
    const unique = []
    const seen = new Set()
    for (const path of paths) {
      if (typeof path !== 'string' || path === '' || seen.has(path)) {continue}
      seen.add(path)
      unique.push(path)
    }
    const readings = new Map()
    if (typeof dirtyProbe !== 'function' || unique.length === 0) {
      return { readings, probed: 0, total: unique.length, budgetMs, unchecked: false }
    }
    const deadline = Number(clock()) + budgetMs
    let timer = null
    const expired = new Promise((resolve) => {
      timer = setTimeout(() => resolve(BUDGET_RACED), Math.max(0, budgetMs))
      if (typeof timer?.unref === 'function') {timer.unref()}
    })
    let cursor = 0
    let raced = false
    const lane = async () => {
      while (cursor < unique.length) {
        if (Number(clock()) >= deadline) {break}
        const path = unique[cursor]
        cursor += 1
        const got = await Promise.race([settleProbe(path), expired])
        if (got === BUDGET_RACED) {raced = true}
        else {readings.set(path, got)}
      }
    }
    try {
      await Promise.all(Array.from({ length: Math.min(concurrency, unique.length) }, () => lane()))
    } finally {
      clearTimeout(timer)
    }
    return {
      readings,
      probed: readings.size,
      total: unique.length,
      budgetMs,
      unchecked: raced || cursor < unique.length
    }
  }

  /**
   * D53：脏读数是伴生信息——探针缺席 / 返回 null / 抛错 / 闸门关闭，一律退化成不警示。
   * 回收提示报错会把 fleet.cleanup 与抽屉回收区整块弄崩，读侧永远没有这个资格。
   * @param {string} worktreePath
   * @returns {Promise<{ total?: number, truncated?: boolean }|null>}
   */
  async function readDirty(worktreePath) {
    if (typeof dirtyProbe !== 'function') {return null}
    try {
      const got = await dirtyProbe({ worktreePath })
      return got !== null && typeof got === 'object' ? got : null
    } catch {
      return null
    }
  }

  /** 从 workspace.list 建 name/branch → path 索引；任何失败都当空索引（提示退化为无 path 版）。 */
  async function ensureWorkspaceIndex() {
    if (workspaceIndex !== null) {return workspaceIndex}
    workspaceIndex = new Map()
    try {
      const list = await host?.workspace?.list?.({})
      for (const workspace of Array.isArray(list?.workspaces) ? list.workspaces : []) {
        if (typeof workspace?.path !== 'string' || workspace.path === '') {continue}
        if (typeof workspace.name === 'string' && workspace.name !== '') {
          workspaceIndex.set(`name:${workspace.name}`, workspace.path)
        }
        if (typeof workspace.branch === 'string' && workspace.branch !== '') {
          workspaceIndex.set(`branch:${workspace.branch}`, workspace.path)
        }
      }
    } catch {
      // 宿主不可达/无权限：索引保持空，回收提示只给 name/branch。
    }
    return workspaceIndex
  }

  /**
   * 单任务的回收信息。D60 不动它的脏读纪律（真机基线 503ms 出警示 / 430ms 无提示）：
   * 一次 getTask、必要时一次读脏，不套汇总路径的并发池与时间预算。
   * F-758：只有 live 才继续读脏给「怎么删」；gone/unknown 各说明自己的态，形状仍是 { hint, path }。
   * @param {string} taskId
   * @returns {Promise<{ hint: string, path: string|null }|null>} 非回收态/无任务/无线索 → null
   */
  async function hintFor(taskId) {
    if (typeof taskId !== 'string' || taskId === '') {return null}
    let row = null
    try {
      row = await store.getTask(taskId)
    } catch {
      return null
    }
    if (!row || !RECYCLABLE_STATUSES.includes(row.status)) {return null}
    let path = rowPath(row)
    if (path === null) {
      const index = await ensureWorkspaceIndex()
      path = pathFromIndex(row, index)
      if (path !== null) {
        row = { ...row, worktreePath: path }
      }
    }
    if (!row.worktreeName && !row.branch && path === null) {return null}
    const state = await livenessOf(path)
    if (state !== 'live') {return { hint: livenessHint(row, path, state), path }}
    const hint = recycleHint(row, await readDirty(path))
    return hint === null ? null : { hint, path }
  }

  /**
   * 全量待回收列表（fleet.cleanup 无参形态）。
   * D60：行一次取完（旧实现每行再走一遍 hintFor，等于每行多一次 getTask），脏读交给 probeMany
   * 的并发池 + 时间预算；没轮到的行出「未逐一核查」，探针失败/闸门关闭的行仍按 D53 出静默文案。
   * D70：另回 `scanned = { probed, total, budgetMs, unchecked }`——**逐行** hint 在命令面板里永远
   * 看不见降级（list 行序 = 探测发车序，前 LIST_PREVIEW 行必然有真读数），预算结论必须由调用方
   * 写进消息头部。F-758：count/items 从此只数**盘上仍在**的目录，另回 gone / unknown 两条分账条数。
   * @returns {Promise<{ count: number, items: Array<{ id: string, title: string, hint: string, path: string }>,
   *   gone: number, unknown: number, scanned: { probed: number, total: number, budgetMs: number, unchecked: boolean } }>}
   *   `total` 是**去重后**的工作树数（同 path 只探一次），所以它可能小于 count。
   */
  async function list() {
    let rows = []
    try {
      rows = (await store.listTasks?.()) ?? []
    } catch {
      rows = []
    }
    const entries = (Array.isArray(rows) ? rows : [])
      .filter(
        (row) => row !== null && row !== undefined && RECYCLABLE_STATUSES.includes(row.status)
      )
      .map((row) => ({ row, path: rowPath(row) }))
    // 缺 path 的行要靠 workspace.list 兜底：整趟最多建一次索引（ensureWorkspaceIndex 带实例级缓存），
    // 不再像旧的逐行 hintFor 那样每行多读一次库、多算一次索引。
    if (entries.some((entry) => entry.path === null)) {
      const index = await ensureWorkspaceIndex()
      for (const entry of entries) {
        if (entry.path === null) {entry.path = pathFromIndex(entry.row, index)}
      }
    }
    // F-758：判据加在探脏**之前**——gone 的行连 git 都不发；三列全空的行不进分账（沿用旧口径）。
    const clues = entries.filter((hit) => hit.path || hit.row.worktreeName || hit.row.branch)
    const states = await Promise.all(clues.map((hit) => livenessOf(hit.path)))
    const live = clues.filter((hit, index) => states[index] === 'live')
    const gone = states.filter((state) => state === 'gone').length
    const unknown = states.length - live.length - gone
    const sweep = await probeMany(live.map((entry) => entry.path))
    const unchecked = sweep.unchecked
      ? {
          unchecked: true,
          probed: sweep.probed,
          total: sweep.total,
          budgetMs: sweep.budgetMs
        }
      : null
    const items = []
    for (const { row, path } of live) {
      const dirty = sweep.readings.has(path) ? sweep.readings.get(path) : unchecked
      const hint = recycleHint({ ...row, worktreePath: path }, dirty)
      items.push({ id: String(row.id ?? ''), title: String(row.title ?? ''), hint, path })
    }
    return {
      count: items.length,
      items,
      gone,
      unknown,
      scanned: {
        probed: sweep.probed,
        total: sweep.total,
        budgetMs: sweep.budgetMs,
        unchecked: sweep.unchecked === true
      }
    }
  }

  return { hintFor, list }
}
