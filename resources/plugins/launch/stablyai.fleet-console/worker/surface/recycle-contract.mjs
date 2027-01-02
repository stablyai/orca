/**
 * F-750：recycle.mjs 的**形状件**（枚举成员与无副作用的纯函数），从那里逐字节搬来，行为一字未改。
 * 判据、处置、审计、闸门仍全部留在 recycle.mjs——拦住删除的那几行不许被拉开。
 */

/** 候选分支的命名空间：调度器只在 `fleet-agent/agent-<taskId>` 上建工作树，别的一律不碰。 */
export const FLEET_BRANCH_NAMESPACE = 'fleet-agent/'

/** 读侧命令（worktree list / merge-base / diff --quiet / branch --list）的单次超时。 */
export const RECYCLE_READ_TIMEOUT_MS = 8_000
/** 写侧命令（worktree remove / branch -d）的单次超时——Windows 上删目录可能卡在文件占用上。 */
export const RECYCLE_WRITE_TIMEOUT_MS = 30_000
/** 判据扫描的并发上限（与 D60 的回收汇总同量级：真机单次 git 17..418ms）。 */
export const DEFAULT_RECYCLE_CONCURRENCY = 6

/** 跳过判据的枚举 reason（顺序即判据顺序；新增必须同步 recycle.test.mjs 的点名用例）。 */
export const RECYCLE_SKIP_REASONS = Object.freeze([
  'status_not_recyclable',
  'missing_branch',
  'outside_namespace',
  'mainline_checkout',
  'missing_worktree_path',
  'mainline_unknown',
  'repo_unresolved',
  'worktree_unregistered',
  'worktree_dir_absent',
  'not_merged',
  'untracked_files',
  'uncommitted_changes',
  'probe_unavailable'
])

/**
 * 处置结局的枚举（干跑候选 = dry_run；范围外的候选 = out_of_scope，apply 才有中间三个）。
 * `deps_via_worktree` 是 F-728 的闸门结局：主仓 `node_modules` 里还有链接经过这棵树，于是
 * **什么都没删**（与 `recycled_dir_pending` 的「元数据已删、目录待清」是两件事，各记各的账）。
 */
export const RECYCLE_OUTCOMES = Object.freeze([
  'dry_run',
  'out_of_scope',
  'recycled',
  'recycled_dir_pending',
  'branch_delete_refused',
  'remove_failed',
  'deferred_by_limit',
  'deps_via_worktree'
])

/** 目录核查结局（跨平台清理的真实结果，与 outcome 分开看：元数据删了不等于目录删了）。 */
export const RECYCLE_DIRECTORY_STATES = Object.freeze([
  'present',
  'removed',
  'pending',
  'absent',
  'unchecked'
])

/** F-748：这两个 reason 的 skip 条目 = `git worktree remove` 没跑过、目录自然还在；apply 档回头收尾，干跑档先预报。 */
export const PENDING_SHELL_REASONS = new Set(['repo_unresolved', 'worktree_unregistered'])

/** F-753 §2.2 预报：判据与计数都在这格（`dirExists` 由调用方给布尔，本模块不碰 fs）——命中就把条目的 directory 报成 present 并返回 1。 */
export function forecastShell(item, dirExists) {
  if (dirExists !== true || !PENDING_SHELL_REASONS.has(item.reason)) {return 0}
  item.directory = 'present'
  return 1
}

/**
 * `fleet.recycle` 返回体的账目零点（F-753 §2.3 从 recycle.mjs 抽段腾行，键与顺序逐字未改）。
 * `shellsPending` 数的是干跑预报出的待后扫壳条数，与 `dirPending`（元数据已删、目录没删掉）两件事，别并。
 */
export function emptyRecycleTotals() {
  return {
    rows: 0,
    considered: 0,
    candidates: 0,
    skipped: 0,
    outOfScope: 0,
    recycled: 0,
    dirPending: 0,
    branchRefused: 0,
    removeFailed: 0,
    deferred: 0,
    depsViaWorktree: 0,
    shellsPending: 0
  }
}

/** 审计 kind（干跑只落一条 plan，避免 100 行刷屏；apply 逐条落 apply/skipped；F-728 闸门落
 * deps_via_worktree——它一条写命令都没发，所以不占 apply 行，免得账目读成「删过了」）。 */
export const RECYCLE_AUDIT_KINDS = Object.freeze({
  plan: 'recycle.plan',
  apply: 'recycle.apply',
  skipped: 'recycle.skipped',
  refused: 'recycle.refused',
  depsViaWorktree: 'recycle.deps_via_worktree'
})

/**
 * `fleet.recycle` 的入参键闭集——**本模块内的单一事实**：`recycle()` 的 JSDoc 与下面的未知键校验器
 * 都以它为准，别再出现「文档写五个、校验查四个」的漂移。逐键类型口径也写在这里（`recycle()` 体内核）：
 * `apply` / `allRepos` 取 `=== true`；`taskId` 非空字符串（**省略 = 全量扫描**，既有契约）；
 * `limit` ≥1 整数或 `null`；`repo` 字符串或 `null`。
 * F-734 的起因就是这一格没有闸：调用方拼成 `taskIds`（一个从来不存在的键），旧代码逐键
 * `params.X !== undefined` 只取它认识的键、静默忽略不认识的，于是那次 apply 等价于「省略 taskId 的
 * 全量扫描」——**拼错一个参数名，把「只清两条已合并分支」变成了「扫全仓删分支」**。
 */
export const RECYCLE_PARAM_KEYS = Object.freeze(['apply', 'taskId', 'limit', 'repo', 'allRepos'])

/**
 * 解析 `git worktree list --porcelain`：按 `worktree <path>` 开一条记录，`branch refs/heads/x` 取短名，
 * `detached` / `bare` 标记该记录没有分支。**首条即主工作树**（git 的固定顺序），主线分支就从这里取。
 * 路径可能是 C 风格引号串（含空格/反斜杠转义），与 parsePorcelainPaths 同一套去引号处理。
 * @param {unknown} stdout
 * @returns {Array<{ path: string, branch: string|null, detached: boolean, bare: boolean }>}
 */
export function parseWorktreeList(stdout) {
  if (typeof stdout !== 'string') {return []}
  const entries = []
  let current = null
  const unquote = (raw) => {
    const value = raw.trim()
    if (value.length > 1 && value.startsWith('"') && value.endsWith('"')) {
      return value.slice(1, -1).replace(/\\(.)/g, (_, ch) => (ch === 'n' ? '\n' : ch))
    }
    return value
  }
  for (const line of stdout.split('\n')) {
    if (line.startsWith('worktree ')) {
      current = { path: unquote(line.slice(9)), branch: null, detached: false, bare: false }
      entries.push(current)
    } else if (current !== null && line.startsWith('branch ')) {
      const ref = unquote(line.slice(7))
      current.branch = ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref
    } else if (current !== null && line.trim() === 'detached') {
      current.detached = true
    } else if (current !== null && line.trim() === 'bare') {
      current.bare = true
    }
  }
  return entries.filter((entry) => entry.path !== '')
}

/**
 * 路径比对键。**不能直接比字符串**：`git worktree list` 在 Windows 上吐 `C:/Users/…`（正斜杠），
 * 而 store 里的 worktreePath 是宿主按平台拼的 `C:\Users\…`。不归一的后果不是报错，是每一条候选
 * 都被读成「未登记的工作树」而跳过——回收通道整体空转且账目看着正常（跨平台陷阱，实测过）。
 * 大小写不敏感只在 Windows 取（POSIX 上 `/Repo` 与 `/repo` 是两个目录，不能混）。
 * 只用于比对；`runGit` 的 cwd 与 `worktree remove` 的参数一律用原串（git 两种写法都吃）。
 */
export function recyclePathKey(value, platform = process.platform) {
  const normalized =
    typeof value === 'string' ? value.trim().replace(/\\/g, '/').replace(/\/+$/, '') : ''
  return platform === 'win32' ? normalized.toLowerCase() : normalized
}

/**
 * 仓库过滤器：把调用方给的 `repo` 对**本轮解析出的** mainPath 集合匹配（宽松但确定）。
 * 归一直接复用 `recyclePathKey`（去首尾空白 + 反斜杠→正斜杠 + 去尾斜杠 + Windows 大小写不敏感），
 * 命中任一条即算：(a) 与 mainPath 全等；(b) mainPath 以 `/` + 该值结尾（`project/orca-fleet-console`）；
 * (c) 该值就是路径的 basename（`orca-fleet-console`）。
 *
 * 命中多个仓时**不猜**：`matched` 清空、候选全数进 `ambiguous`，由调用方拒绝执行——两个仓里挑一个
 * 删工作树不是可以替用户决定的事。空串（或只剩斜杠的 `/`）归一后为空 → 一律 unmatched，
 * 这条方向是安全的：宁可 0 候选，也绝不退化成「没匹配上就全来」。
 * @param {Array<{ mainPath?: string|null }>|null|undefined} repos
 * @returns {{ matched: string[], ambiguous: string[] }}
 */
export function matchRepos(repos, repo, platform = process.platform) {
  const needle = typeof repo === 'string' ? recyclePathKey(repo, platform) : ''
  if (needle === '') {return { matched: [], ambiguous: [] }}
  const hits = []
  for (const entry of Array.isArray(repos) ? repos : []) {
    const key = recyclePathKey(entry?.mainPath, platform)
    if (key === '') {continue}
    const base = key.slice(key.lastIndexOf('/') + 1)
    if (key === needle || key.endsWith(`/${needle}`) || base === needle) {hits.push(entry.mainPath)}
  }
  return hits.length > 1 ? { matched: [], ambiguous: hits } : { matched: hits, ambiguous: [] }
}

/**
 * `git worktree remove` 的**脏闸门**拒绝形态（真机文案 `fatal: '...' contains modified or untracked
 * files, use --force to delete it`）。只有这一种拒绝值得重试一次别的口径；路径不存在 / 锁 / 权限
 * 之类的失败带 force 也一样是失败，不该被误当成假脏。
 */
export function isDirtyGateRefusal(result) {
  const text = `${result?.stderr ?? ''} ${result?.stdout ?? ''}`.toLowerCase()
  return text.includes('contains modified or untracked files')
}
