/**
 * D50：工作树 / 分支回收的**执行档**（`fleet.recycle` 请求面；提示档在同目录 cleanup.mjs）。
 *
 * 授权范围（用户拍板，本模块就是这条授权的形状）：**只回收「已完全并入主线 且 工作树干净」的那些**；
 * 有任何未提交改动就跳过并上报；未并入的一律不动。`apply` 缺省 false = 干跑，只算账不碰任何东西。
 *
 * 授权还有**第二个轴：范围**。库里可以同时挂着用户的几个真实项目，而「回收已并入且树干净者」这句话
 * 的量纲是在某一个仓里说的——`repos[]` 里两仓的 mainline 甚至不同名。所以 `repo` / `allRepos` 把范围
 * 变成可寻址的入参：`repo` 只在**本轮解析出的 mainPath** 上过滤（不猜路径），匹配不上就是 **0 候选**，
 * 绝不退化成「没匹配上就全来」；一个值撞进多个仓也不猜（`recycle.repo_ambiguous`，把候选 mainPath
 * 列回去）。判据结论（`skipped`）与范围结论（`outOfScope`）分开记账——并进一个数就没法区分
 * 「87 条可回收」和「90 条可回收但我只授权了 87」。
 *
 * 而 **`apply:true` 必须显式选仓**（`repo` 非空 或 `allRepos:true`，二者取一）：默认跨仓不再是能静默
 * 发生的事，说不清范围就在任何判据扫描、任何一条 git 写命令之前拒绝（`recycle.scope_undetermined`），
 * 只回显本轮真正扫到的 `repos`（每仓一次只读 `worktree list`，路径只从 git 的答复来）。这道拒绝不新开
 * 通道：它和判据、执行共用同一道 `allowLocalDirectGit` 闸，闸门关闭仍然在任何 git 调用之前。
 *
 * 三条入选判据按顺序跑，任一条不过就跳过并记一个枚举 reason（读侧要能机读地数「因为什么没删」）：
 * 1. `git merge-base --is-ancestor <branch> <mainline>` 退出码 0。判据是「分支是主线的**祖先**」，
 *    不是「diff 为空」（未并的分支相对主线也可以零差异）、也不是「任务状态是 done」（done 只代表
 *    审核人放过，不代表合过）。
 * 2. 工作树干净。**这里必须处理一个真机陷阱**：`git status --porcelain -uall` 会因为 LF→CRLF 归一化
 *    （以及 `--no-optional-locks` 下无法回写刷新过的 index）把文件报成已修改，而 `git diff` 输出是
 *    **零字节**（真机 agent-T-139 实测：status 有一行 ` M .../orca-runner.mjs`，diff 为空）。只信
 *    status 的话几乎所有工作树都会被判脏，回收形同虚设。口径 = status 有内容**且**（存在未跟踪条目
 *    或 `git diff --quiet HEAD` 非零）才算脏；用 `HEAD` 而不是裸 `--quiet`（工作树 vs 索引）是为了
 *    把「已 add 未 commit」也算成未提交改动——那一半在裸 `--quiet` 下是干净的，而授权说的是
 *    「有任何未提交改动就跳过」。脏读数复用 host/git-diff.mjs 的 createWorktreeDirtyProbe
 *    （D48/D53 的 `-uall` 计数与下界口径），不另起炉灶。T-149 起这段判据本体在
 *    host/worktree-clean.mjs（自动抢救共用同一把尺），本面只注入自己的 execFile / probe。
 * 3. 命名空间与归属：分支必须在 `fleet-agent/` 下、不是主线检出、不是主线工作树本身、任务状态必须
 *    是回收态（done/failed，与 cleanup.mjs 的 RECYCLABLE_STATUSES 同源——running/queued/paused 的
 *    工作树正被 agent 写，wait_review 还没放行）。
 *
 * 执行 = `git worktree remove <path>` + `git branch -d <branch>`，都在**主线工作树**里跑（`git branch -d`
 * 不能删当前检出的分支，而候选分支各自被自己的 worktree 检出着）。**用 `-d` 绝不用 `-D`**：`-d` 在
 * 「未并入」时的拒删正是判据 1 之外的第二道闸——真机自测里判据 1 与 `-d` 必须意见一致才算数。
 * `worktree remove` 默认不带 `--force`（那道拒脏闸门是判据 2 之外的第三道闸）；唯一的例外是
 * 「status 假脏而 diff 为空」这一态——同一个 LF→CRLF 陷阱会让 git 自己的 remove 也拒（真机实测
 * `contains modified or untracked files, use --force`），不开补档整条通道对本机就是空转。补档只在
 * 三条同时成立时发一次（判据 2 走的是假脏口径 + 首次拒绝的正是脏闸门 + 动手前原地重证干净），
 * 并且把 `forced:'eol-only'` 记在条目上，见 execute 上方。真脏的树在任何一档都拿不到 `--force`。
 *
 * Windows 真实语义（判据按这个写，不按「命令退出码 0 才算删掉」写）：`git worktree remove` 经常
 * **元数据已删但目录删不掉**（`failed to delete '<dir>': Permission denied`，被宿主进程占着），随后
 * 手工 `rmdir` 还可能 `Device or resource busy`。所以「目录还在」**不等于失败**：结论一律以
 * `git worktree list` 与 `git branch --list` 里条目是否消失为准。F-739 起这一档不再直接是终态：目录还在
 * 时当场试一刀 **link-safe 收尾**（host/deps-shell.mjs——只收「顶层只剩 node_modules、里面只有链接与空
 * 目录」的那种壳，链接只 unlink 本身，绝不用 `fs.rm(recursive)` 之类的写法穿进 D:/.pnpm-store），收尾没
 * 收成才落 `recycled_dir_pending` 这个**独立结局**（既不是 error，也不是完全成功），并把收尾的枚举与两个
 * 计数写进 `item.detail`。
 *
 * F-728 是第三条同族陷阱，而且是**真机踩过**的那条：agent 工作树的 `node_modules` 是指向主仓的
 * junction（D72 依赖通道），子智能体在树里跑 `pnpm` 时，pnpm 把工作树当项目根，把包链接写进这条
 * junction 背后的**主仓** `node_modules`，target 按它当时看到的 cwd 记录。于是主仓的依赖从此经过
 * 那棵一次性工作树——回收把它删掉的那一刻，主仓 170 条链接一起悬空（T-174 事故：husky pre-commit
 * 直接起不来，只能在仓库根 `pnpm install --offline` 重接）。所以执行档在 `git worktree remove` 起
 * **之前**跑 `scanDepsLinksViaWorktree`：只要还有链接经过这棵树，本条**一条写命令都不发**，落
 * `deps_via_worktree` 结局 + `recycle.deps_via_worktree` 审计，把「先重接链接再回收」写在 `item.detail`
 * 里交给操作者。闸门不是失败：`apply:true` 仍返回 `ok:true`，只是少删一个目录并留下证词；插件绝不
 * 代跑 `pnpm install`（那是用户环境的写操作），也绝不在插件里改主仓 `node_modules`。
 *
 * 还有一条同族陷阱：Windows 上 `git worktree list` 吐 `C:/Users/…`（正斜杠），而 store 里的
 * worktreePath 是宿主按平台拼的 `C:\\Users\\…`。直接比字符串**不会报错**，只会把每条候选都读成
 * 「未登记的工作树」全数跳过——通道静默空转、账目看着正常。所以比对一律走 `recyclePathKey`；
 * 归一只用在比对上，发给 git 的 cwd 与参数保持原串（`worktree remove` 两种写法都吃）。
 *
 * 边界：全程不动 `git config`、不 push、不 fetch、不 prune、不碰 `~/.qoder`、不接受调用方指定的
 * 路径（路径只从 store 的 tasks.worktree_path 来，与 D46 抢救同一条纪律）。这是**第 6 个** worker 直连
 * git 点，复用 `allowLocalDirectGit` 闸门（host/direct-git-policy.mjs），闸门关闭在任何校验之前拒绝。
 * 审计只落 `recycle.*` 的可复核行，detail 只有 id / 分支名 / 路径 / 枚举 reason，不放任何命令输出原文
 * （git 的 stderr 可能整段夹带路径与 advice，进出审计会把表撑爆且没有复核价值）。
 */

import { execFile as execFileCallback } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'

import { describeShellSweep, sweepDepsShell } from '../host/deps-shell.mjs'
import { defaultDirectGitPolicy } from '../host/direct-git-policy.mjs'
import { createWorktreeDirtyProbe } from '../host/git-diff.mjs'
import { createWorktreeCleanJudge } from '../host/worktree-clean.mjs'
import { DEP_LINK_REL, scanDepsLinksViaWorktree } from '../host/worktree-deps.mjs'
import { RECYCLABLE_STATUSES } from './cleanup.mjs'
import {
  emptyRecycleTotals,
  forecastShell,
  FLEET_BRANCH_NAMESPACE,
  PENDING_SHELL_REASONS,
  RECYCLE_READ_TIMEOUT_MS,
  RECYCLE_WRITE_TIMEOUT_MS,
  DEFAULT_RECYCLE_CONCURRENCY,
  RECYCLE_AUDIT_KINDS,
  RECYCLE_PARAM_KEYS,
  parseWorktreeList,
  recyclePathKey,
  matchRepos,
  isDirtyGateRefusal
} from './recycle-contract.mjs'

/** git 失败摘要进返回体的长度上限（审计不放摘要，只放枚举）。 */
const STDERR_SNIPPET_MAX = 160

const defaultExecFile = promisify(execFileCallback)

/** 正整数归一（limit / 并发用）：非有限数、≤0、字符串一律回默认，绝不把池开成 0 路静默停摆。 */
function positiveInt(value, fallback) {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : Number.NaN
  return Number.isFinite(n) && n > 0 ? n : fallback
}

/** execFile reject 的形状 → 统一的 { ok:false, code, stdout, stderr }（非零退出是答案，不是异常）。 */
function failureShape(cause) {
  const error = cause ?? {}
  const code = typeof error.code === 'number' ? error.code : null
  const stderr = typeof error.stderr === 'string' ? error.stderr : ''
  const message = typeof error.message === 'string' ? error.message : String(cause)
  return {
    ok: false,
    code,
    stdout: typeof error.stdout === 'string' ? error.stdout : '',
    stderr: stderr.trim() === '' ? message : stderr,
    timedOut: error.killed === true || code === null
  }
}

/**
 * 未知入参键即拒（F-734）：破坏性面上的拼错不能静默退化成「少了一个过滤条件」——少了 `taskId`
 * 就是全仓扫描，而返回体照样 `ok:true`。文案点名**每一处**未知键（字典序、去重）并回显允许清单，
 * 让调用方当场知道自己拼错了什么，而不是事后发现别人的分支没了。
 * @param {Record<string, unknown>} params 已归一的入参对象
 */
function assertRecycleParamKeys(params) {
  const unknown = [
    ...new Set(Object.keys(params).filter((key) => !RECYCLE_PARAM_KEYS.includes(key)))
  ].sort()
  if (unknown.length === 0) {return}
  const named = unknown.map((key) => `"${key}"`).join('、')
  throw new Error(
    `fleet.recycle: 未知入参 ${named}——fleet.recycle 只接受 ${RECYCLE_PARAM_KEYS.join('|')}，未执行任何回收`
  )
}

/**
 * 回收面：`recycle(input)` 既是干跑也是执行档，`apply` 决定。
 * @param {{ store: { listTasks?: (filter?: object) => Promise<object[]>, getTask?: (id: string) => Promise<object|null>,
 *     appendAudit?: (kind: string, detail: object) => Promise<unknown> },
 *   execFile?: (file: string, args: string[], options?: object) => Promise<{ stdout: unknown, stderr?: unknown }>,
 *   directGit?: { isEnabled: () => Promise<boolean>, refusal: (action: string) => string },
 *   dirtyProbe?: ((input: { worktreePath: string }) => Promise<object|null>)|null,
 *   pathExists?: (path: string) => boolean, platform?: string, now?: () => number,
 *   readTimeoutMs?: number, writeTimeoutMs?: number, concurrency?: number }} deps
 */
export function createRecycleSurface({
  store,
  execFile = defaultExecFile,
  directGit = defaultDirectGitPolicy,
  dirtyProbe = null,
  pathExists = null,
  readTimeoutMs = RECYCLE_READ_TIMEOUT_MS,
  writeTimeoutMs = RECYCLE_WRITE_TIMEOUT_MS,
  concurrency = DEFAULT_RECYCLE_CONCURRENCY,
  platform = process.platform,
  now = Date.now
} = {}) {
  if (typeof execFile !== 'function') {
    throw new TypeError('createRecycleSurface: execFile 必须是函数')
  }
  if (typeof directGit?.isEnabled !== 'function' || typeof directGit?.refusal !== 'function') {
    throw new TypeError('createRecycleSurface: directGit 必须是 { isEnabled, refusal } 策略')
  }
  if (typeof store?.listTasks !== 'function') {
    throw new TypeError('createRecycleSurface: store 必须有 listTasks')
  }
  const laneCount = positiveInt(concurrency, DEFAULT_RECYCLE_CONCURRENCY)
  const clock = typeof now === 'function' ? now : Date.now
  const exists = typeof pathExists === 'function' ? pathExists : (path) => safeExists(path)
  const samePath = (a, b) => recyclePathKey(a, platform) === recyclePathKey(b, platform)
  // 脏读数默认复用 D48/D53 修好的那个探针（同一份 `-uall` 计数与下界护栏、同一把闸门），
  // 并共用本面的 execFile 桩，免得「命令形状」在两个探针里各测一遍。
  const probe =
    typeof dirtyProbe === 'function'
      ? dirtyProbe
      : createWorktreeDirtyProbe({ execFile, directGit })

  /** 一次 git 调用，永不抛：非零退出/超时都归一成 { ok:false, code, stderr }。 */
  async function runGit(cwd, args, timeoutMs) {
    if (typeof cwd !== 'string' || cwd.trim() === '') {
      return { ok: false, code: null, stdout: '', stderr: 'missing cwd', timedOut: false }
    }
    try {
      const result = await execFile('git', args, {
        cwd,
        timeout: timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true
      })
      return {
        ok: true,
        code: 0,
        stdout: typeof result?.stdout === 'string' ? result.stdout : '',
        stderr: typeof result?.stderr === 'string' ? result.stderr : '',
        timedOut: false
      }
    } catch (cause) {
      return failureShape(cause)
    }
  }

  /** 主线工作树 + 主线分支：按行从候选工作树问 `git worktree list`（同库共享 refs，一次调用拿全）。 */
  async function resolveTopology(samplePath) {
    const res = await runGit(
      samplePath,
      ['--no-optional-locks', 'worktree', 'list', '--porcelain'],
      readTimeoutMs
    )
    if (!res.ok) {
      return { ok: false, reason: 'repo_unresolved', mainPath: null, mainline: null, entries: [] }
    }
    const entries = parseWorktreeList(res.stdout)
    const main = entries[0] ?? null
    if (main === null) {
      return { ok: false, reason: 'repo_unresolved', mainPath: null, mainline: null, entries: [] }
    }
    const mainline = main.bare || main.detached ? null : main.branch
    return {
      ok: true,
      reason: mainline === null ? 'mainline_unknown' : null,
      mainPath: main.path,
      mainline,
      entries
    }
  }

  /** 当前登记的 worktree **比对键**集合（验证用，每次真删后重读——缓存会让「删掉了」查不出来）。 */
  async function registeredPaths(mainPath) {
    const res = await runGit(
      mainPath,
      ['--no-optional-locks', 'worktree', 'list', '--porcelain'],
      readTimeoutMs
    )
    if (!res.ok) {return null}
    return new Set(
      parseWorktreeList(res.stdout).map((entry) => recyclePathKey(entry.path, platform))
    )
  }

  /** 分支是否还在（`git branch --list <exact>` 非空 = 还在）。读不到按「还在」处理（宁可少删）。 */
  async function branchExists(mainPath, branch) {
    const res = await runGit(
      mainPath,
      ['--no-optional-locks', 'branch', '--list', branch],
      readTimeoutMs
    )
    if (!res.ok) {return true}
    return res.stdout.trim() !== ''
  }

  /** 判据 1：分支是主线的祖先。退出码 0=已并入、1=未并入、其它=读不到（不许当成未并入，也不许当成已并入）。 */
  async function mergedIntoMainline(mainPath, branch, mainline) {
    const res = await runGit(
      mainPath,
      ['--no-optional-locks', 'merge-base', '--is-ancestor', branch, mainline],
      readTimeoutMs
    )
    if (res.ok) {return { merged: true }}
    if (res.code === 1) {return { merged: false }}
    return { merged: null, snippet: snippet(res.stderr) }
  }

  /**
   * 判据 2：工作树干净（CRLF 陷阱的处理点）。判据本体已抽到 host/worktree-clean.mjs——
   * T-149 的回合耗尽自动抢救用同一把尺，两处各写一遍迟早只修一边。
   * `eolOnly:true` = 「status 有内容但 diff 为空」这个假脏态（不是真干净），执行档据此才允许
   * 走 worktree remove 的 `--force` 补档，见 execute 上方注释。
   * @returns {(worktreePath: string) => Promise<{ clean: boolean, eolOnly: boolean, reason: string|null }>}
   */
  const worktreeClean = createWorktreeCleanJudge({ probe, execFile, readTimeoutMs })

  /**
   * 单行判据扫描（顺序执行、任一条不过就短路并带一个枚举 reason）。
   *
   * 拓扑**按行解析**而不是全局一次：fleet 的 store 里可以同时挂着好几个项目（各自独立仓库），
   * 拿 A 仓库的 `worktree list` 去判 B 仓库的分支会把 B 全数误判成 `worktree_unregistered`。
   * 一次 `git worktree list --porcelain` 同时给出主线路径、主线分支与登记集合，正好够用。
   * @param {object} row store 任务行
   */
  async function assess(row) {
    const branch = typeof row.branch === 'string' ? row.branch.trim() : ''
    const worktreePath = typeof row.worktreePath === 'string' ? row.worktreePath.trim() : ''
    const item = {
      taskId: String(row.id ?? ''),
      status: String(row.status ?? ''),
      branch: branch === '' ? null : branch,
      worktreePath: worktreePath === '' ? null : worktreePath,
      mainPath: null,
      mainline: null,
      disposition: 'skip',
      reason: null,
      merged: null,
      clean: null,
      eolOnly: false,
      inScope: true,
      forced: null,
      outcome: null,
      directory: null,
      detail: null
    }
    const skip = (reason) => {
      item.reason = reason
      return item
    }
    if (!RECYCLABLE_STATUSES.includes(row.status)) {return skip('status_not_recyclable')}
    if (branch === '') {return skip('missing_branch')}
    if (!branch.startsWith(FLEET_BRANCH_NAMESPACE)) {return skip('outside_namespace')}
    if (worktreePath === '') {return skip('missing_worktree_path')}

    const topology = await resolveTopology(worktreePath)
    if (!topology.ok) {
      // 问不出拓扑只有两种可能：目录本身没了（POSIX 上删干净了），或它早已不是有效工作树
      // （Windows 上常见「元数据已注销、残留目录还在」）。前者报 absent，后者报读不到，都不动手。
      return skip(exists(worktreePath) ? 'repo_unresolved' : 'worktree_dir_absent')
    }
    if (topology.mainline === null) {return skip('mainline_unknown')}
    item.mainPath = topology.mainPath
    item.mainline = topology.mainline
    if (branch === topology.mainline) {return skip('mainline_checkout')}
    if (samePath(worktreePath, topology.mainPath)) {return skip('mainline_checkout')}
    if (!topology.entries.some((entry) => samePath(entry.path, worktreePath))) {
      // git 不认识这个路径：目录可能已被手工删掉（库里还挂着行），也可能路径记错。两种都不动手。
      return skip(exists(worktreePath) ? 'worktree_unregistered' : 'worktree_dir_absent')
    }

    const merge = await mergedIntoMainline(topology.mainPath, branch, topology.mainline)
    if (merge.merged === null) {
      item.detail = merge.snippet
      return skip('probe_unavailable')
    }
    item.merged = merge.merged
    if (!merge.merged) {return skip('not_merged')}

    const clean = await worktreeClean(worktreePath)
    item.clean = clean.clean
    item.eolOnly = clean.eolOnly === true
    if (!clean.clean) {return skip(clean.reason ?? 'probe_unavailable')}

    item.disposition = 'candidate'
    item.reason = null
    return item
  }

  /**
   * 范围未定时的**轻量发现**：每仓一次 `git worktree list --porcelain`（首条即主线），
   * 不跑判据、不发任何写命令。已经归入某个仓的路径不再重复问，所以成本是「仓数」量级而不是
   * 「行数」量级；问不出拓扑的路径也记为看过，同一条死路径不会二次 spawn。
   * 只为把本轮**真正扫到的**仓回显给调用方（「你刚才其实想动两个仓」），不猜、不从 store 拼路径。
   */
  async function discoverRepos(rows) {
    const found = new Map()
    const seen = new Set()
    for (const row of rows) {
      const worktreePath = typeof row.worktreePath === 'string' ? row.worktreePath.trim() : ''
      if (worktreePath === '') {continue}
      const key = recyclePathKey(worktreePath, platform)
      if (seen.has(key)) {continue}
      seen.add(key)
      const topology = await resolveTopology(worktreePath)
      if (!topology.ok || topology.mainPath === null) {continue}
      found.set(topology.mainPath, topology.mainline)
      for (const entry of topology.entries) {seen.add(recyclePathKey(entry.path, platform))}
    }
    return [...found.entries()].map(([mainPath, mainline]) => ({ mainPath, mainline }))
  }

  /**
   * 执行档：remove + branch -d，结论一律靠复查（不看命令退出码，Windows 语义见文件头）。
   *
   * **EOL 假脏的第二档**（真机实测，非推测）：`git worktree remove` 自带一道 status 脏闸门，而它用的是
   * `git status` 那套读数——于是上面那个 LF→CRLF 陷阱在这里会**第二次**咬人：同一棵树 status 报
   * ` M a.mjs`、`git diff HEAD` 零字节，第一次 remove 直接回
   * `fatal: '...' contains modified or untracked files, use --force to delete it`，退出 128，
   * 元数据与目录都还在。不处理它的话，回收通道对本机绝大多数工作树都是空转。
   * 这里只开一条**极窄**的补档：仅当（a）该树是靠「diff 为空 + 无未跟踪条目」判成干净的（假脏态），
   * 且（b）首次 remove 报的正是这道脏闸门，且（c）**动手前原地重证一次**干净（这几秒里可能有别的写）
   * ——三条全满足才带 `--force` 重试，并把 `forced:'eol-only'` 记在条目上供复核。真脏的树（有内容差异
   * 或有未跟踪文件）在 (a)/(c) 就被挡死，`--force` 永远到不了它们面前；`-D` 则任何情况下都不出现。
   *
   * F-728 闸门排在**任何写命令之前**（连 `worktree remove` 都不起）：主仓 `node_modules` 里只要还有
   * 链接经过这棵树，删它就是删主仓的依赖图。判据不 raise、不把回收变成硬失败，只少删一个目录 + 落证词。
   */
  async function execute(item) {
    const { worktreePath, branch } = item
    const topology = await resolveTopology(worktreePath)
    if (!topology.ok || topology.mainPath === null) {
      // 连仓库都定位不了就谈不上删：报独立结局，不动任何东西。
      item.outcome = 'remove_failed'
      item.directory = exists(worktreePath) ? 'present' : 'absent'
      item.detail = topology.reason ?? 'repo_unresolved'
      return item
    }
    const scan = scanDepsLinksViaWorktree(path.join(topology.mainPath, DEP_LINK_REL), worktreePath)
    if (scan.viaWorktree > 0) {
      item.outcome = 'deps_via_worktree'
      item.directory = 'present'
      item.detail =
        `viaWorktree=${scan.viaWorktree} dangling=${scan.dangling}；主仓根跑 ` +
        'pnpm install --offline --frozen-lockfile --ignore-scripts 重接链接后再回收'
      await audit(RECYCLE_AUDIT_KINDS.depsViaWorktree, {
        taskId: item.taskId,
        count: scan.viaWorktree,
        dangling: scan.dangling,
        samples: scan.samples
      })
      return item
    }
    let removed = await runGit(
      topology.mainPath,
      ['worktree', 'remove', worktreePath],
      writeTimeoutMs
    )
    if (!removed.ok && item.eolOnly === true && isDirtyGateRefusal(removed)) {
      const reproved = await worktreeClean(worktreePath)
      if (reproved.clean && reproved.eolOnly === true) {
        removed = await runGit(
          topology.mainPath,
          ['worktree', 'remove', '--force', worktreePath],
          writeTimeoutMs
        )
        item.forced = 'eol-only'
      }
    }
    const listed = await registeredPaths(topology.mainPath)
    const stillRegistered =
      listed === null ? true : listed.has(recyclePathKey(worktreePath, platform))
    if (stillRegistered) {
      item.outcome = 'remove_failed'
      item.directory = exists(worktreePath) ? 'present' : 'absent'
      item.detail = snippet(removed.stderr)
      return item
    }
    const deletable = await runGit(topology.mainPath, ['branch', '-d', branch], writeTimeoutMs)
    const branchStillThere = await branchExists(topology.mainPath, branch)
    if (branchStillThere) {
      // 工作树元数据已清、分支被 `-d` 挡下：这正是第二道闸生效的样子，不改用 -D 硬删。
      item.outcome = 'branch_delete_refused'
      item.directory = exists(worktreePath) ? 'pending' : 'removed'
      item.detail = snippet(deletable.stderr)
      return item
    }
    const dirPresent = exists(worktreePath)
    // F-739 当场收尾：只剩依赖壳（顶层就一个 node_modules、里面全是链接与空目录）就收掉它，
    // 否则照旧 pending。路径只取 tasks.worktree_path 原值；一次为限、不重试；收尾失败绝不外抛、
    // 绝不把整次 recycle 变成 error——EBUSY/EPERM 在这台机器上是常态，正是它当初 pending 的原因。
    const sweep = dirPresent ? await sweepDepsShell(worktreePath) : null
    const stillThere = dirPresent === true && exists(worktreePath)
    item.outcome = stillThere ? 'recycled_dir_pending' : 'recycled'
    item.directory = stillThere ? 'pending' : 'removed'
    if (!removed.ok || dirPresent) {
      item.detail =
        `${snippet(removed.stderr)} ${sweep === null ? '' : describeShellSweep(sweep)}`.trim()
    }
    return item
  }

  /** 有界并发把 fn 打到每一项（保持入参顺序的结果位置）。 */
  async function mapBounded(items, fn) {
    const out = new Array(items.length)
    let cursor = 0
    const lane = async () => {
      while (cursor < items.length) {
        const index = cursor
        cursor += 1
        out[index] = await fn(items[index], index)
      }
    }
    await Promise.all(Array.from({ length: Math.min(laneCount, items.length) }, () => lane()))
    return out
  }

  /** 一条审计，任何失败都不许把回收面弄崩（写侧的账目是伴生信息，不是执行结果）。 */
  async function audit(kind, detail) {
    try {
      await store.appendAudit?.(kind, detail)
    } catch {
      // 审计写不进去不该回滚已经发生的 git 事实；返回体里照样有这一条。
    }
  }

  /** repoFilter 的回显形状：没命中时把传入值带回去，让审查日志分辨「全仓」与「单仓但空集」。 */
  const filterEcho = (matched, unmatchedValue) => ({
    matched,
    unmatched: matched.length === 0 ? unmatchedValue : null,
    reason: matched.length === 0 ? 'repo_filter_no_match' : null
  })

  /**
   * @param {object} [input] 入参键集以 `RECYCLE_PARAM_KEYS` 为单一事实（逐键类型写在该常量的注释里），
   *   清单之外的键当场抛——见 `assertRecycleParamKeys`
   * @returns {Promise<object>} 见 shared/fleet-protocol.mjs 的 REQUESTS.recycle 注释
   */
  async function recycle(input = {}) {
    const params = typeof input === 'object' && input !== null ? input : {}
    // 校验在 `apply` 求值之前：干跑与执行档同口径，不许「干跑能过、apply 才炸」。
    assertRecycleParamKeys(params)
    const startedAt = Number(clock())
    const apply = params.apply === true
    if (
      params.taskId !== undefined &&
      (typeof params.taskId !== 'string' || params.taskId.trim() === '')
    ) {
      throw new Error('fleet.recycle: taskId 必须是非空字符串（省略 = 全量扫描）')
    }
    let limit = null
    if (params.limit !== undefined && params.limit !== null) {
      if (!Number.isFinite(params.limit) || Math.trunc(params.limit) < 1) {
        throw new Error('fleet.recycle: limit 必须是 ≥1 的整数')
      }
      limit = Math.trunc(params.limit)
    }
    if (params.repo !== undefined && params.repo !== null && typeof params.repo !== 'string') {
      throw new Error('fleet.recycle: repo 必须是字符串（省略 = 不按仓过滤）')
    }
    const taskId = typeof params.taskId === 'string' ? params.taskId.trim() : ''
    const repoGiven = typeof params.repo === 'string'
    const repo = repoGiven ? params.repo.trim() : ''
    const allRepos = params.allRepos === true

    const base = {
      ok: true,
      apply,
      mode: apply ? 'apply' : 'dry-run',
      taskId: taskId === '' ? null : taskId,
      limit,
      repo: repoGiven ? repo : null,
      allRepos,
      repoFilter: null,
      repos: [],
      totals: emptyRecycleTotals(),
      skippedByReason: {},
      items: [],
      durationMs: 0
    }

    if (!(await directGit.isEnabled())) {
      const refusal = directGit.refusal(
        'git worktree remove / branch -d（fleet.recycle 工作树回收）'
      )
      await audit(RECYCLE_AUDIT_KINDS.refused, { apply, reason: 'gate_closed' })
      return { ...base, ok: false, error: refusal, durationMs: Number(clock()) - startedAt }
    }

    let rows = []
    if (taskId !== '') {
      const row = typeof store.getTask === 'function' ? await store.getTask(taskId) : null
      if (!row) {throw new Error(`fleet.recycle: 任务 ${taskId} 不存在`)}
      rows = [row]
    } else {
      rows = (await store.listTasks()) ?? []
    }
    const all = Array.isArray(rows) ? rows.filter((row) => row !== null && row !== undefined) : []
    base.totals.rows = all.length
    // 全量扫描先按状态滤：几百行里非回收态的连 git 都不用起。指定 taskId 时**不滤**——
    // 审核人点名问一条，要拿到「为什么这条不动」的枚举 reason，而不是一个空清单。
    const pool = taskId === '' ? all.filter((row) => RECYCLABLE_STATUSES.includes(row.status)) : all
    base.totals.considered = pool.length

    // **本单的护栏**：破坏性 apply 必须显式选仓。`repo` 或 `allRepos:true` 二者取一，说不清范围就拒绝，
    // 且拒绝在任何判据扫描与任何 git 写命令之前（此处只允许每仓一次的只读 `worktree list`）。
    // 空串 / 纯空白 repo 不算「显式选了一个仓」——它匹配不上任何仓，走的是全仓未定的路。
    // 干跑不受此约束（无副作用），但回显 repoFilter 让日志分得清全仓与单仓视图。
    if (apply && !allRepos && !(repoGiven && repo !== '')) {
      const scanned = await discoverRepos(pool)
      await audit(RECYCLE_AUDIT_KINDS.refused, {
        apply,
        reason: 'scope_undetermined',
        repos: scanned.map((entry) => entry.mainPath)
      })
      return {
        ...base,
        ok: false,
        apply: false,
        mode: 'dry-run',
        repos: scanned,
        error: {
          code: 'recycle.scope_undetermined',
          reason:
            'fleet.recycle: apply:true 必须显式选仓——给 repo=<mainPath> 只动那一个仓，' +
            '或给 allRepos:true 明确授权跨仓。**默认跨仓不再是可静默发生的事**：' +
            'store 里可以同时挂着用户的几个真实项目，不带过滤器的 apply 会把范围外的仓一起删掉。' +
            `本次扫到 ${scanned.length} 个仓，见 error.repos。`,
          repos: scanned
        },
        durationMs: Number(clock()) - startedAt
      }
    }

    if (pool.length === 0) {
      // 一行都没得评也要回显范围：给了 repo 就不是「全仓视图」，报 null 会把单仓空集读成全仓空集。
      if (repoGiven) {base.repoFilter = filterEcho([], repo)}
      base.durationMs = Number(clock()) - startedAt
      await audit(RECYCLE_AUDIT_KINDS.plan, summarize(base))
      return base
    }

    // 逐行判据：每行自己解析所在仓库的主线，多项目库才不会互相误判。
    const assessed = await mapBounded(pool, (row) => assess(row))
    const repos = new Map()
    for (const item of assessed) {
      if (typeof item.mainPath === 'string' && item.mainPath !== '') {
        repos.set(item.mainPath, item.mainline)
      }
    }
    base.repos = [...repos.entries()].map(([mainPath, mainline]) => ({ mainPath, mainline }))

    // 仓库过滤器只在**已解析出的 mainPath** 上做（不接受调用方指定的路径，与判据同一条纪律），
    // 且必须在任何写命令之前定下来：命中多个仓就拒绝、不替调用方挑一个；匹配不上就是 0 候选。
    let filter = null
    if (repoGiven) {
      const resolved = matchRepos(base.repos, repo, platform)
      if (resolved.ambiguous.length > 0) {
        await audit(RECYCLE_AUDIT_KINDS.refused, {
          apply,
          reason: 'repo_filter_ambiguous',
          repos: resolved.ambiguous
        })
        return {
          ...base,
          ok: false,
          apply: false,
          mode: 'dry-run',
          repoFilter: { matched: [], unmatched: repo, reason: 'repo_filter_ambiguous' },
          error: {
            code: 'recycle.repo_ambiguous',
            reason:
              `fleet.recycle: repo="${repo}" 同时命中 ${resolved.ambiguous.length} 个仓，` +
              '回收范围必须唯一，不替调用方挑一个；请改用下列完整 mainPath 之一',
            repos: resolved.ambiguous
          },
          durationMs: Number(clock()) - startedAt
        }
      }
      filter = resolved.matched
      base.repoFilter = filterEcho(filter, repo)
    }

    let executed = 0
    const items = []
    for (const item of assessed) {
      if (item.disposition !== 'candidate') {
        items.push(item)
        base.totals.skipped += 1
        base.skippedByReason[item.reason] = (base.skippedByReason[item.reason] ?? 0) + 1
        if (!apply) {base.totals.shellsPending += forecastShell(item, exists(item.worktreePath))}
        if (apply) {
          if (taskId !== '' && PENDING_SHELL_REASONS.has(item.reason) && exists(item.worktreePath))
            {item.detail = describeShellSweep(await sweepDepsShell(item.worktreePath))} // 只留证词
          await audit(RECYCLE_AUDIT_KINDS.skipped, {
            taskId: item.taskId,
            branch: item.branch,
            worktreePath: item.worktreePath,
            reason: item.reason
          })
        }
        continue
      }
      if (filter !== null && !filter.some((mainPath) => samePath(mainPath, item.mainPath))) {
        // 判据全过而范围没授权：这是**范围**结论，不能并进 candidates（apply 会动的条数）
        // 也不能并进 skipped（判据结论）。条目留在 items 里，账目才数得回来。
        item.inScope = false
        item.outcome = 'out_of_scope'
        base.totals.outOfScope += 1
        items.push(item)
        continue
      }
      item.inScope = true
      base.totals.candidates += 1
      if (!apply) {
        item.outcome = 'dry_run'
        // 干跑不去 stat：目录状态没核过就明说「unchecked」，免得读的人以为已经确认过。
        item.directory = 'unchecked'
        items.push(item)
        continue
      }
      if (limit !== null && executed >= limit) {
        item.outcome = 'deferred_by_limit'
        base.totals.deferred += 1
        items.push(item)
        continue
      }
      executed += 1
      await execute(item)
      if (item.outcome === 'recycled') {base.totals.recycled += 1}
      else if (item.outcome === 'recycled_dir_pending') {base.totals.dirPending += 1}
      else if (item.outcome === 'branch_delete_refused') {base.totals.branchRefused += 1}
      // F-728 闸门：什么都没删，也就**不是** removeFailed（那条报的是「发过 remove 而没删掉」），
      // 更不能并进 dirPending（那是元数据已删、目录待清）。单独一列，读数才不撒谎。
      else if (item.outcome === 'deps_via_worktree') {base.totals.depsViaWorktree += 1}
      else {base.totals.removeFailed += 1}
      items.push(item)
      if (item.outcome !== 'deps_via_worktree') {
        await audit(RECYCLE_AUDIT_KINDS.apply, {
          taskId: item.taskId,
          branch: item.branch,
          worktreePath: item.worktreePath,
          outcome: item.outcome,
          directory: item.directory
        })
      }
    }

    base.items = items
    base.durationMs = Number(clock()) - startedAt
    await audit(RECYCLE_AUDIT_KINDS.plan, summarize(base))
    return base
  }

  return { recycle }
}

/** 摘要只留计数、仓库集合、**范围回显**与原因分布：几百行 items 不进审计。 */
function summarize(out) {
  return {
    apply: out.apply,
    repos: out.repos,
    repo: out.repo ?? null,
    allRepos: out.allRepos === true,
    repoFilter: out.repoFilter ?? null,
    totals: out.totals,
    skippedByReason: out.skippedByReason,
    durationMs: out.durationMs
  }
}

/** 失败摘要：只给一行、截断，且只进返回体不进审计。 */
function snippet(text) {
  const oneLine = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : ''
  return oneLine.slice(0, STDERR_SNIPPET_MAX)
}

/** 目录存在性核查：stat 抛错（权限/路径过长）一律按「还在」，宁可不删也不谎报已清。 */
function safeExists(path) {
  try {
    return existsSync(path)
  } catch {
    return true
  }
}
