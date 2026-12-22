/**
 * `git diff <base>...HEAD` 的分页封装（F-401 diff.patch 产物 / F-402 大 diff 分页审阅）。
 * 与 git-diffstat.mjs 同套设计约束：纯可注入、绝不抛错、失败一律返回 { error }。
 *
 * 设计决策（均为定死的行为，不是实现细节）：
 * - execFile 可注入（默认 promisify(child_process.execFile)）；参数数组、不走 shell；
 *   cwd = 任务 worktree 绝对路径（TaskRow.worktreePath）。不用 `git -C <path>`：与
 *   git-diffstat.mjs 的 cwd 口径一致，路径交给 execFile 的 cwd 选项，免引号/转义差异。
 * - base 规则：必须是任务记录的 base（TaskRow.base）：非空字符串、不以 `-` 开头、不含空白。
 *   base 缺失/非法时返回明确 error，绝不退化成 `git diff HEAD~1`（证据采集式 diff，禁止），
 *   也不探测「仓库默认分支」做 merge-base——那要多轮 git 探测且 fork 流程下 origin/main 与
 *   本地 main 有歧义；调度器派发的任务都带 base（workspace.create 的 baseBranch），缺 base
 *   的任务还没进评审态，本就没有可审的 diff。错误文案给出可操作提示。
 * - 分页：按行切，每页 ≤ pageSize 字节（默认 64KiB；逐行累加 UTF-8 字节数 + 每行换行 1B），
 *   加下一行会超预算时换页；单行本身超预算（如压缩产物）独占一页——无法按行内切，如实保留。
 *   总页数超过 maxPages（默认 256，防御性上限 ≈16MiB diff）时返回 error，引导去终端看完整 diff。
 *   页大小取 64KiB 而非 256KiB：单页 patch + 元数据进 JSON 后远低于桥的 256KiB/1MiB 双上限，
 *   编辑器 pre 渲染 64KiB 文本也不卡（F-402「大 diff 分页不卡」）。
 * - 返回 { pages, page, lines, patch }：pages=总页数、page=实际返回页（请求越界自动夹回
 *   [1, pages]）、lines=diff 总行数、patch=该页文本（不带结尾换行）。空 diff → pages=1、
 *   lines=0、patch=''（单页空串，编辑器显示占位）。
 * - 失败（worktree 缺失 / base 非法 / 页码或页大小非法 / git 非零退出 / 超时 / maxBuffer 超限）
 *   都返回 { error }，绝不抛错。错误消息只含退出码与 stderr 摘要（截 200 字符），
 *   绝不包含 patch 内容。
 * - token/secret 纪律：本模块不写日志、不落盘、不进 git config；patch 只经返回值进桥响应。
 * - task.branch 目前不参与 diff 计算：worktree 的 HEAD 就是任务分支（worktree 按分支检出），
 *   `base...HEAD` 即 merge-base(base, HEAD)..HEAD 的改动（与 git-diffstat 的 --shortstat 同口径）；
 *   branch 留在入参签名上，为将来两站式 `base..branch` 比较留口。
 * - D39：`git diff <base>...HEAD` 比的是**两个提交**，工作树与索引一律不看——所以未 add 的改动、
 * 已 add 未 commit 的改动、未跟踪新文件三类脏活儿在这条 patch 里全都是「没有」。failed 任务
 * 常常是 agent 改了一半就死，评审面打开 diff 看到空 patch，读起来等于「这活没干」。本模块因此
 * 额外用同一份 cwd 跑一次 `git status --porcelain`，把 `dirtyFiles` / `uncommitted` 如实附在
 * 成功返回里（见 createWorktreeDirtyProbe）。**patch 的语义一点没动**：脏改动不进 patch，
 * 混进去就是拿未提交的半成品冒充分支事实。
 * - D48：这一次 status 读取带 `--untracked-files=all`。默认的 `-u=normal` 把整棵未跟踪目录折成
 *   一行，真机 T-108 因此报成 `dirtyFiles:1`（实际 14 个文件），同一根因污染 D39 的概要。
 *   摊开后条数可能爆炸，所以计数受 `DIRTY_FILE_COUNT_MAX` 护栏：到上限即停并回报
 *   `truncated:true` + `truncatedAt`，返回体与概要正文都把它读成「至少这么多」，绝不抛错。
 * - D39 的三态：读到了 → `dirtyFiles: n`（0 = 干净）；读不到（工作树已不存在 / git 非零退出 /
 *   超时）→ **两个字段都不出现**。缺字段与 0 是两件事，看板上一个是「没法判断」，一个是「确实干净」。
 *   D48 再加一个可选键 `dirtyTruncated:true`（只在截断时出现）：有了它 `dirtyFiles:500` 才是
 *   一个下界而不是精确读数。
 * - PRD §4 隔离：这里是「worker 直连 workspace 文件系统」的三处之一，受 `allowLocalDirectGit`
 *   开关管（见 direct-git-policy.mjs）。开关关掉时**在任何参数校验之前**返回 { error } 拒绝文案，
 *   连 git 都不碰：先校验会把「整条通道被关」误报成「任务缺 base」这类可操作但无关的提示。
 */

import { execFile as execFileCallback } from 'node:child_process'
import { promisify } from 'node:util'

import { defaultDirectGitPolicy } from './direct-git-policy.mjs'

/** 单页字节预算（UTF-8，含每行结尾换行 1B）。PRD 非功能项：diff 每页 ≤256KiB，这里取 64KiB。 */
export const DEFAULT_GIT_DIFF_PAGE_BYTES = 64 * 1024
/** 分页数防御上限：超过说明 diff 大到地图内审阅没有意义（≈16MiB），引导去终端看。 */
export const DEFAULT_GIT_DIFF_MAX_PAGES = 256
/** 单次 git diff 超时上限（毫秒）。 */
export const DEFAULT_GIT_DIFF_TIMEOUT_MS = 10_000
/** execFile 输出缓冲上限：≥ maxPages × pageSize（16MiB）再留余量；超限 execFile 会 reject。 */
export const DEFAULT_GIT_DIFF_MAX_BUFFER = 32 * 1024 * 1024

/** 错误消息里 stderr 摘要的上限（防 git advice 刷屏；不含 patch）。 */
const STDERR_SNIPPET_MAX = 200

/** `git status --porcelain` 单次读取的超时上限（毫秒）——只数条目、不读文件内容。 */
export const DEFAULT_DIRTY_PROBE_TIMEOUT_MS = 5000
/** 脏清单的输出缓冲上限：脏到行文本吃掉 4MiB 的树，计数已经没有审阅意义，按读不到处理。 */
const DIRTY_PROBE_MAX_BUFFER = 4 * 1024 * 1024

/**
 * D48：未跟踪按**文件**展开。`git status --porcelain` 默认 `-u=normal` 会把整棵未跟踪目录折成
 * 一行目录名（真机 T-108 那次 `dirtyFiles:1` / `files:["plugins/fleet-console/acceptance/"]`，
 * 而提交里实际是 14 个文件——少报一个数量级）。所有「数脏/列脏」的读取都必须带这个旗标，
 * 否则两套口径会分叉。被 .gitignore 忽略的项不受影响（那是 `--ignored` 的语义，不是这里的）。
 */
export const UNTRACKED_ALL_FLAG = '--untracked-files=all'
/**
 * D48：脏清单一次最多数到几条，超了就停下并回报 `truncated`。
 *
 * 为什么是这个量级：`-uall` 把目录折行摊开后，构建产物（node_modules 之外的 dist/coverage/
 * 生成代码）能轻易铺出几千行，而 4MiB 缓冲只挡得住「字节能塞下」，挡不住「把 4000 个数完」。
 * 取 500 = 现场清单上限 `SALVAGE_FILE_LIST_MAX`(20) 的 25 倍：
 * - 上限之上：真机最大的真实抢救是 14 个文件，一次很宽的重构也就几百个，500 不会截到活；
 * - 上限之下：到 4000 个产物那种规模时「具体几个」已经不是评审要回答的问题，报「≥500 且已截断」
 *   比报一个假装精确的 4000 更诚实；
 * - 成本：500 行 porcelain ≈ 30KB，远低于 4MiB 缓冲，而进事件/审计的仍然只有那个数字与
 *   前 20 条路径（受 `SALVAGE_FILE_LIST_MAX` 与 `EVENT_VIEW_TEXT_MAX`(512 字符) 管）。
 */
export const DIRTY_FILE_COUNT_MAX = 500

/**
 * 解析 `git status --porcelain`（v1）输出为条目计数。纯函数，把「读 git」与「数脏」分开测。
 * 每行一个条目，形状是 `XY<空格>path`：`??` = 未跟踪，X 非空格 = 索引相对 HEAD 有变（已 add
 * 未 commit），Y 非空格 = 工作区相对索引有变（改了没 add）。同一个文件既暂存又继续改会在两栏各
 * 计一次，所以三栏之和可能大于 total——那是 porcelain 的形状，不是数错。
 * D48：`-uall` 之后未跟踪目录不再折行，条数可能爆炸；数到 `max` 就停并标 `truncated`
 * （**不抛错**——读侧的脏数只是观测，观测把动作弄崩是本末倒置）。
 * @param {unknown} stdout
 * @param {number} [max] 计数上限，默认 DIRTY_FILE_COUNT_MAX
 * @returns {{ total: number, staged: number, unstaged: number, untracked: number,
 *   truncated?: true, truncatedAt?: number }|null}
 *   非字符串输入 → null（读不到）；空串/只有换行 → `{ total: 0, … }`（干净，与读不到是两件事）。
 *   `truncated`/`truncatedAt` **只在真的截断时出现**（缺键 = 没截断，与既有「可选键只在发生时带」
 *   同风格），且此时 `total === truncatedAt === max`。
 */
export function parsePorcelainStatus(stdout, max = DIRTY_FILE_COUNT_MAX) {
  if (typeof stdout !== 'string') {return null}
  const limit = Number.isFinite(max) && max > 0 ? Math.trunc(max) : DIRTY_FILE_COUNT_MAX
  const out = { total: 0, staged: 0, unstaged: 0, untracked: 0 }
  for (const line of stdout.split('\n')) {
    // `status.displayCommentPrefix` 这类用户配置会在条目前面插 `# branch.oid …` 注释行。
    if (line === '' || line.trim() === '' || line.startsWith('#')) {continue}
    if (out.total >= limit) {
      out.truncated = true
      out.truncatedAt = limit
      return out
    }
    const x = line[0] ?? ' '
    const y = line[1] ?? ' '
    out.total += 1
    if (x === '?' && y === '?') {out.untracked += 1}
    else {
      if (x !== ' ') {out.staged += 1}
      if (y !== ' ') {out.unstaged += 1}
    }
  }
  return out
}

/**
 * D39：创建「工作树未提交改动」读取器（与 createCommitSubjects / createGitDiffStat 同签名风格）。
 * `--no-optional-locks` 不是可选的：概要/diff 读的是**别人可能正在写**的工作树，不带这个旗标
 * `git status` 会顺手刷新并写回 index——观测动作改动被观测对象，在 agent 还活着的 worktree 上
 * 尤其不能干。
 * D48：`--untracked-files=all` 同样不是可选的——不带它整棵未跟踪目录只算一行（少报一个数量级）。
 * @param {{ execFile?: (file: string, args: string[], options?: object) => Promise<{ stdout: unknown }>,
 *   timeoutMs?: number, directGit?: { isEnabled: () => Promise<boolean> },
 *   maxDirtyCount?: number }} [options]
 * @returns {(input: { worktreePath?: string|null }) => Promise<ReturnType<typeof parsePorcelainStatus>>}
 */
export function createWorktreeDirtyProbe({
  execFile = defaultExecFile,
  timeoutMs = DEFAULT_DIRTY_PROBE_TIMEOUT_MS,
  directGit = defaultDirectGitPolicy,
  maxDirtyCount = DIRTY_FILE_COUNT_MAX
} = {}) {
  if (typeof execFile !== 'function') {
    throw new TypeError('createWorktreeDirtyProbe: execFile 必须是函数')
  }
  if (typeof directGit?.isEnabled !== 'function') {
    throw new TypeError('createWorktreeDirtyProbe: directGit 必须有 isEnabled')
  }
  if (!Number.isFinite(maxDirtyCount) || maxDirtyCount <= 0) {
    throw new TypeError('createWorktreeDirtyProbe: maxDirtyCount 必须是正数')
  }
  return async function readDirtyWorktree({ worktreePath } = {}) {
    // 闸门先于参数校验：与 createGitDiff / createCommitSubjects 同口径（关的是一条通道）。
    if (!(await directGit.isEnabled())) {return null}
    const cwd = typeof worktreePath === 'string' ? worktreePath.trim() : ''
    if (cwd === '') {return null}
    try {
      const result = await execFile(
        'git',
        ['--no-optional-locks', 'status', '--porcelain', UNTRACKED_ALL_FLAG],
        {
          cwd,
          timeout: timeoutMs,
          maxBuffer: DIRTY_PROBE_MAX_BUFFER,
          windowsHide: true
        }
      )
      return parsePorcelainStatus(result?.stdout, maxDirtyCount)
    } catch {
      return null
    }
  }
}

const defaultExecFile = promisify(execFileCallback)

/**
 * 创建 diff 分页提供器。
 * @param {Object} [options]
 * @param {(file: string, args: string[], options?: object) => Promise<{ stdout: string, stderr: string }>}
 *   [options.execFile] git 执行器（测试桩注入，默认 promisify(child_process.execFile)）。
 * @param {number} [options.timeoutMs] 单次 git diff 超时，默认 10000。
 * @param {number} [options.maxPages] 分页数上限，默认 256。
 * @param {number} [options.maxBuffer] execFile 输出缓冲上限，默认 32MiB。
 * @param {{ isEnabled: () => Promise<boolean>, refusal: (action: string) => string }}
 *   [options.directGit] `allowLocalDirectGit` 闸门（见 direct-git-policy.mjs）；默认走模块级绑定，
 *   测试可注入假策略。
 * @param {(input: { worktreePath?: string|null }) => Promise<{ total: number }|null>}
 *   [options.dirtyProbe] D39 脏改动读取器，默认 createWorktreeDirtyProbe()（复用同一个 execFile 桩）。
 * @param {number} [options.maxDirtyCount] D48 脏计数上限，默认 DIRTY_FILE_COUNT_MAX（转给默认探针）。
 * @returns {{ getDiff: (task: { worktreePath?: string|null, base?: string|null, branch?: string|null,
 *   id?: string }, options?: { page?: number, pageSize?: number }) =>
 *   Promise<{ pages: number, page: number, lines: number, patch: string,
 *     dirtyFiles?: number, uncommitted?: boolean, dirtyTruncated?: true } | { error: string }> }}
 */
export function createGitDiff({
  execFile = defaultExecFile,
  timeoutMs = DEFAULT_GIT_DIFF_TIMEOUT_MS,
  maxPages = DEFAULT_GIT_DIFF_MAX_PAGES,
  maxBuffer = DEFAULT_GIT_DIFF_MAX_BUFFER,
  directGit = defaultDirectGitPolicy,
  dirtyProbe = null,
  maxDirtyCount = DIRTY_FILE_COUNT_MAX
} = {}) {
  if (typeof execFile !== 'function') {
    throw new TypeError('createGitDiff: execFile 必须是函数')
  }
  if (typeof directGit?.isEnabled !== 'function' || typeof directGit?.refusal !== 'function') {
    throw new TypeError('createGitDiff: directGit 必须是 { isEnabled, refusal } 策略')
  }
  if (dirtyProbe !== null && typeof dirtyProbe !== 'function') {
    throw new TypeError('createGitDiff: dirtyProbe 必须是函数或 null')
  }
  if (!Number.isFinite(maxDirtyCount) || maxDirtyCount <= 0) {
    throw new TypeError('createGitDiff: maxDirtyCount 必须是正数')
  }
  const readDirty = dirtyProbe ?? createWorktreeDirtyProbe({ execFile, directGit, maxDirtyCount })
  for (const [name, value] of [
    ['timeoutMs', timeoutMs],
    ['maxPages', maxPages],
    ['maxBuffer', maxBuffer]
  ]) {
    if (!Number.isFinite(value) || value <= 0) {
      throw new TypeError(`createGitDiff: ${name} 必须是正数`)
    }
  }

  /**
   * @param {{ worktreePath?: string|null, base?: string|null, branch?: string|null, id?: string }} task
   * @param {{ page?: number, pageSize?: number }} [options]
   */
  return {
    async getDiff(task, options = {}) {
      if (!(await directGit.isEnabled())) {
        return { error: directGit.refusal('git diff <base>...HEAD（fleet.diff 分页）') }
      }
      const row = typeof task === 'object' && task !== null ? task : {}
      const cwd = typeof row.worktreePath === 'string' ? row.worktreePath.trim() : ''
      if (cwd === '') {
        return { error: '任务缺少 worktreePath（worktree 绝对路径尚未落库），无法计算 diff' }
      }
      const base = row.base
      // base 是 rev：拒绝空值、选项注入与含空白的引用（`A...HEAD` 里的 A 必须是干净 rev）。
      if (
        typeof base !== 'string' ||
        base.trim() === '' ||
        base.startsWith('-') ||
        /\s/.test(base)
      ) {
        return {
          error: `任务缺少可用的 base 分支记录${typeof base === 'string' && base.trim() !== '' ? `（"${base}" 不是合法 rev）` : ''}，无法计算 diff（本工具不做 HEAD~1 之类证据采集式猜测，请用带 base 的任务重跑）`
        }
      }
      const rawPage = options?.page ?? 1
      // 页码小数向下取整（1.9 → 1）；取整后 <1（0、0.2、负数）与非数字都报错。
      if (typeof rawPage !== 'number' || !Number.isFinite(rawPage) || Math.floor(rawPage) < 1) {
        return { error: 'page 必须是 ≥1 的数字' }
      }
      const page = Math.floor(rawPage)
      const pageSize = options?.pageSize ?? DEFAULT_GIT_DIFF_PAGE_BYTES
      if (!Number.isFinite(pageSize) || pageSize < 1) {
        return { error: 'pageSize 必须是 ≥1 的数字（字节）' }
      }

      let stdout = ''
      let stderr = ''
      try {
        const result = await execFile('git', ['diff', `${base}...HEAD`], {
          cwd,
          timeout: timeoutMs,
          maxBuffer,
          windowsHide: true
        })
        stdout = typeof result?.stdout === 'string' ? result.stdout : ''
        stderr = typeof result?.stderr === 'string' ? result.stderr : ''
      } catch (cause) {
        const error = cause ?? {}
        const message = error.message !== undefined ? String(error.message) : String(cause)
        // reject 的 Error 自带 stderr（execFile 约定）：优先取它做摘要，其次 result.stderr。
        const stderrText =
          typeof error.stderr === 'string' && error.stderr !== '' ? error.stderr : stderr
        const snippet = stderrText.trim().slice(0, STDERR_SNIPPET_MAX)
        return {
          error: `git diff ${base}...HEAD 失败: ${message}${snippet !== '' ? ` | ${snippet}` : ''}`
        }
      }

      // 按行切页（UTF-8 字节预算；结尾换行的空尾巴不算一行）。
      const lines = stdout.split('\n')
      if (lines.length > 0 && lines.at(-1) === '') {lines.pop()}
      const pages = []
      let current = []
      let currentBytes = 0
      for (const line of lines) {
        const lineBytes = Buffer.byteLength(line, 'utf8') + 1
        if (current.length > 0 && currentBytes + lineBytes > pageSize) {
          pages.push(current)
          current = []
          currentBytes = 0
        }
        current.push(line)
        currentBytes += lineBytes
      }
      if (current.length > 0 || pages.length === 0) {pages.push(current)}
      if (pages.length > maxPages) {
        return {
          error: `diff 过大（${lines.length} 行 → ${pages.length} 页，超过 ${maxPages} 页上限），请在终端查看完整 diff`
        }
      }
      const target = Math.min(Math.max(1, Math.floor(page)), pages.length)
      // D39：patch 只覆盖分支上的提交，脏改动要靠这一次 status 才不会被读成「什么都没干」。
      const dirty = await readDirty({ worktreePath: cwd })
      return {
        pages: pages.length,
        page: target,
        lines: lines.length,
        patch: pages[target - 1].join('\n'),
        ...(dirty !== null
          ? {
              dirtyFiles: dirty.total,
              uncommitted: dirty.total > 0,
              // D48：截断时 dirtyFiles 是下界不是精确值——不带这个键，500 就会被读成「正好 500」。
              ...(dirty.truncated === true ? { dirtyTruncated: true } : {})
            }
          : {})
      }
    }
  }
}
