/**
 * D46：把「任务自己工作树里没提交的活」落一笔 commit 到「该任务自己的分支」上
 * （`fleet.action salvage` 的实现层，接线见 worker/host/task-actions.mjs 的 salvage 分支）。
 *
 * 动因（取证见 docs/live-completeness-audit.md §37/§39）：agent 撞回合上限/被杀而收口为 failed 时，
 * 活往往干完了但没提交；而 §37 证明重派既不复用也不会删除同名残留工作树（宿主给它加 `-N` 后缀
 * 另开目录与分支），于是那份改动留在一个库里已经没有记录指向的目录里烂掉。本模块就是「先抢救、
 * 再重跑」这一步的唯一执行者（真机 T-106 当时只能由审核人手工 `git add -A && git commit` 兜回来）。
 *
 * 设计约束（与 git-diff.mjs / git-diffstat.mjs / change-summary.mjs 同一套，都是定死的行为）：
 * - **路径只从任务记录来**：`worktreePath` 由调用方（task-actions 从 `tasks.worktree_path` 取出的行）
 *   传入，本模块绝不接受「用户直接指定的目录」，也不做任何路径拼接/回退猜测——抢救是这条线上唯一
 *   会**写**工作树的直连点，越界一次的后果是往别人的目录里落 commit。
 * - **只 add + commit**：不 push、不 merge、不删工作树、不改分支名、不动 git config/remote、不建分支。
 *   命令用参数数组交给 execFile，不走 shell；`cwd` 用工作树绝对路径（与另四个直连点同口径，
 *   不用 `git -C`，免引号/转义差异）。
 * - 分支就是工作树当前检出的分支（调度器按 `fleet-agent/agent-<taskId>` 建 worktree），本模块
 *   不 checkout、不校验分支名与 taskId 相等——校验了也不会改做什么，只会把「有活可救」误挡在门外。
 * - **幂等**：动手前先 `git status --porcelain`，干净就返回 `{ committed:false }`，绝不产生第二笔
 *   空 commit（所以永远不带 `--allow-empty`）。
 * - **失败不改任务状态**：任何 git 失败都抛 `SalvageError`（带 `salvageCode` 机读码），由上层
 *   原样转成看板错误 + 一条审计/时间线事件；本模块自己不碰状态机，也不重试。
 * - commit message 自证来源（subject 写明「由舰队代为收拢，非 agent 自提交」）——不许留下
 *   「agent 自己提交过」的假证据链。
 * - PRD §4 隔离：这是**第 5 个** worker 直连 git 点（前四个：git-diff / git-diffstat / github/pr
 *   的 push / change-summary），复用同一把 `allowLocalDirectGit` 闸门；闸门关闭在**任何参数校验
 *   之前**拒绝，与另四处同口径（关的是一条通道，不是这一行的数据问题）。
 * - 读侧命令（rev-parse / status / 取 SHA）一律带 `--no-optional-locks`：被读的工作树可能正被
 *   别的进程写，观测动作不该顺手改被观测对象。`git add`/`git commit` 是写操作，**必须**拿锁，
 *   不带这个旗标。
 * - 脏清单缓冲上限沿用 createWorktreeDirtyProbe 的量级（4MiB），超限按 git 失败处理——脏到吃掉
 *   4MiB 行文本的树，逐笔抢救本来也不该在看板上做。
 * - D48：数脏/列脏的这一次 status 带 `--untracked-files=all`（旗标与计数上限
 *   `DIRTY_FILE_COUNT_MAX` 都从 git-diff.mjs 引，与概要/diff 那条读取共用同一口径，不留两套数法）。
 *   默认的 `-u=normal` 把整棵未跟踪目录折成一行：真机 T-108 因此报 `dirtyFiles:1` /
 *   `files:["plugins/fleet-console/acceptance/"]`，而那笔提交里实际是 14 个文件。
 *   **只改计数与列清单的精度，不改行为面**：仍然只 add + commit、干净树仍然 `committed:false`、
 *   仍然不动状态。摊开后条数可能爆炸，所以到上限即停并回报 `dirty.truncated`，正文与事件文本
 *   把它写成「至少 N 项（已截断）」，而不是把几千行塞进返回值或事件 payload。
 */

import { execFile as execFileCallback } from 'node:child_process'
import { promisify } from 'node:util'

import { defaultDirectGitPolicy } from './direct-git-policy.mjs'
import { DIRTY_FILE_COUNT_MAX, UNTRACKED_ALL_FLAG, parsePorcelainStatus } from './git-diff.mjs'

/** 抢救时间线事件的 kind（编辑器标签见 board 的 EVENT_KIND_LABELS；D38 merge_pending 同做法）。 */
export const SALVAGE_EVENT_KIND = 'salvage'
/**
 * 一笔抢救的**来源**（T-149 新增，闭集）。它只改提交文案，不改任何 git 行为——
 * 人工点与调度器自动做共用同一个内核，但下一个人必须能从提交本身分辨是谁的决定、
 * 以及有没有过评审：自动抢救的那一笔**必须**带「未评审」，否则它会被当成已过质量门的提交合掉。
 */
export const SALVAGE_ORIGINS = Object.freeze(['manual', 'turn_exhaustion'])
/** 写侧命令（add/commit）的单次超时上限（毫秒）——比读侧的 5s 宽松，大仓 add 确实会慢。 */
export const SALVAGE_WRITE_TIMEOUT_MS = 20_000
/** 读侧命令（rev-parse/status/rev-parse HEAD）的单次超时上限（毫秒）。 */
export const SALVAGE_READ_TIMEOUT_MS = 8_000
/** 事件/审计里列出的文件路径条数上限（工作树可能有几百项，文本要塞得进抽屉）。 */
export const SALVAGE_FILE_LIST_MAX = 20
/** D48：脏计数的条数上限（与概要/diff 同一把尺，见 git-diff.mjs 的 DIRTY_FILE_COUNT_MAX 注释）。 */
export const SALVAGE_DIRTY_COUNT_MAX = DIRTY_FILE_COUNT_MAX
/** 错误消息里 stderr 摘要的上限（防 git advice 刷屏）。 */
const STDERR_SNIPPET_MAX = 200
/** commit subject 的字符上限（git 惯例 50~72；中文按字符计，超了只截尾巴不加省略号以外的花样）。 */
export const SALVAGE_SUBJECT_MAX_CHARS = 72
/** 脏清单输出的缓冲上限（与 createWorktreeDirtyProbe 同量级）。 */
const STATUS_MAX_BUFFER = 4 * 1024 * 1024
/** 允许进 commit message 的 taskId 形状：任务展示 id 是 `T-<n>` 这类短令牌，绝不是路径或选项。 */
const TASK_ID_RE = /^[A-Za-z0-9._-]{1,40}$/

/** 机读错误码（落审计、给上层判「哪种失败」用；文案变了不影响这些码）。 */
export const SALVAGE_ERROR_CODES = Object.freeze([
  'gate_closed',
  'bad_task_id',
  'missing_worktree',
  'not_a_worktree',
  'status_failed',
  'add_failed',
  'commit_failed'
])

const defaultExecFile = promisify(execFileCallback)

/** 抢救过程的分类错误：`salvageCode` 是机读码，`message` 是给人看的一句中文。 */
export class SalvageError extends Error {
  /** @param {string} message @param {string} code SALVAGE_ERROR_CODES 之一 */
  constructor(message, code) {
    super(message)
    this.name = 'SalvageError'
    this.salvageCode = code
  }
}

/** 失败原因的可读摘要：execFile reject 的 Error 自带 stderr（execFile 约定），优先用它。 */
function failureSnippet(cause) {
  const error = cause ?? {}
  const message =
    typeof error.message === 'string' && error.message !== '' ? error.message : String(cause)
  const stderr = typeof error.stderr === 'string' ? error.stderr.trim() : ''
  const snippet = stderr.slice(0, STDERR_SNIPPET_MAX)
  return snippet === ''
    ? message.slice(0, STDERR_SNIPPET_MAX)
    : `${message.slice(0, 120)} | ${snippet}`
}

/** 目录不存在（而不是「存在但不是仓库」）的判据：spawn 阶段的 ENOENT / 系统的找不到路径措辞。 */
function isMissingDirectory(cause) {
  const code = String(cause?.code ?? '')
  const blob = `${String(cause?.message ?? '')} ${String(cause?.stderr ?? '')}`.toLowerCase()
  return (
    code === 'ENOENT' ||
    code === 'PATH_NOT_FOUND' ||
    blob.includes('no such file or directory') ||
    blob.includes('cannot find the path') ||
    blob.includes('system cannot find the file')
  )
}

/**
 * 解析 `git status --porcelain` 的条目路径（v1 形状 `XY path`，重命名是 `XY old -> new`，
 * 带特殊字符的路径会被 git 整体加双引号）。与 parsePorcelainStatus 共用同一套行筛选规则，
 * 保证「列出的文件」与「计数」来自同一批行——计数说 6 项而清单只列得出一半是不能接受的。
 * @param {unknown} stdout @param {number} [max] @returns {string[]}
 */
export function parsePorcelainPaths(stdout, max = SALVAGE_FILE_LIST_MAX) {
  if (typeof stdout !== 'string') {return []}
  const paths = []
  for (const line of stdout.split('\n')) {
    if (line === '' || line.trim() === '' || line.startsWith('#')) {continue}
    let path = line.slice(3)
    const arrow = path.indexOf(' -> ')
    if (arrow !== -1) {path = path.slice(arrow + 4)}
    if (path.length > 1 && path.startsWith('"') && path.endsWith('"')) {
      path = path.slice(1, -1)
    }
    if (path !== '' && !paths.includes(path)) {paths.push(path)}
    if (paths.length >= max) {break}
  }
  return paths
}

/**
 * 来源归一：只认 SALVAGE_ORIGINS 里的字面量，其余（含拼错的自动档）一律退回 `'manual'`。
 * 方向是刻意的——`'manual'` 是本次改动前**唯一**存在的文案，未知值不该凭空造出第三种提交署名。
 * @param {unknown} origin @returns {string}
 */
function resolveOrigin(origin) {
  return SALVAGE_ORIGINS.includes(origin) ? origin : SALVAGE_ORIGINS[0]
}

/**
 * 抢救提交的文案（纯函数，便于把「写 git」与「自证来源的措辞」分开测）。
 * subject 必须明说这是舰队代提交——真机 T-106 的教训是：人工代提交只在审核会话里留了一句口头说明，
 * 库里与 git 历史里都没有「这不是 agent 提交的」这条证据。
 * D48：`dirty.truncated` 为真时 total 是**下界**（计数在 truncatedAt 处停了），正文必须写成
 * 「至少 N 项（计数已截断）」——把下界报成一个看起来精确的数，正是本缺陷要治的毛病。
 * T-149：`origin='turn_exhaustion'` 时 subject 换成「回合耗尽自动抢救 …（未评审，含 N 个文件）」——
 * 「未评审」是这一笔的**唯一护栏**：它不是人点的，也没跑过任何质量门。缺省 `'manual'` 与旧文案逐字不变。
 * @param {string} taskId @param {{ total?: number, staged?: number, unstaged?: number,
 *   untracked?: number, truncated?: boolean, truncatedAt?: number }} dirty
 *   @param {string} [origin] SALVAGE_ORIGINS 之一
 * @returns {{ subject: string, body: string, message: string }}
 */
export function buildSalvageCommitMessage(taskId, dirty = {}, origin = SALVAGE_ORIGINS[0]) {
  const total = Number.isFinite(dirty?.total) ? Math.max(0, Math.trunc(dirty.total)) : 0
  const truncated = dirty?.truncated === true
  const counted = truncated
    ? `至少 ${total} 项（脏清单计数在 ${Number.isFinite(dirty.truncatedAt) ? dirty.truncatedAt : total} 项处截断，实际更多）`
    : `共 ${total} 项`
  const auto = origin === 'turn_exhaustion'
  const subject = auto
    ? `chore(fleet): 回合耗尽自动抢救 ${taskId}（未评审，含${truncated ? '至少' : ''} ${total} 个文件）`
    : `chore(fleet): salvage 未提交改动（${taskId} 由舰队代为收拢，非 agent 自提交）`
  const body = auto
    ? `回合耗尽收口为 failed 后，调度器在 ${taskId} 自己的工作树里自动代为提交，` +
      `${counted}（已暂存 ${dirty.staged ?? 0} · 未 add ${dirty.unstaged ?? 0} · 未跟踪 ${dirty.untracked ?? 0}）。` +
      `这一笔**没有经过任何评审、没有跑过任何质量门**，任务状态仍是 failed；` +
      `未 push、未 merge、未删工作树。` +
      `这不是 agent 自己的提交。`
    : `由 fleet 看板的「抢救改动」动作在 ${taskId} 自己的工作树里代为提交，` +
      `${counted}（已暂存 ${dirty.staged ?? 0} · 未 add ${dirty.unstaged ?? 0} · 未跟踪 ${dirty.untracked ?? 0}）。` +
      `未 push、未 merge、未删工作树；这不是 agent 自己的提交。`
  return {
    subject:
      subject.length > SALVAGE_SUBJECT_MAX_CHARS
        ? subject.slice(0, SALVAGE_SUBJECT_MAX_CHARS)
        : subject,
    body,
    message: `${subject}\n\n${body}`
  }
}

/**
 * 创建抢救器。生产不注入也能跑（execFile 用 node:child_process，闸门走模块级绑定）。
 * @param {{ execFile?: (file: string, args: string[], options?: object) => Promise<{ stdout: unknown, stderr?: unknown }>,
 *   directGit?: { isEnabled: () => Promise<boolean>, refusal: (action: string) => string },
 *   readTimeoutMs?: number, writeTimeoutMs?: number, maxFiles?: number,
 *   maxDirtyCount?: number }} [options]
 * @returns {{ inspect: (input: { worktreePath?: string|null }) => Promise<{ dirty: object, files: string[] }>,
 *   salvage: (input: { worktreePath?: string|null, taskId?: string }) =>
 *     Promise<{ committed: boolean, dirty: object, files: string[], commit?: string|null, message?: string, subject?: string }> }}
 */
export function createWorktreeSalvager({
  execFile = defaultExecFile,
  directGit = defaultDirectGitPolicy,
  readTimeoutMs = SALVAGE_READ_TIMEOUT_MS,
  writeTimeoutMs = SALVAGE_WRITE_TIMEOUT_MS,
  maxFiles = SALVAGE_FILE_LIST_MAX,
  maxDirtyCount = SALVAGE_DIRTY_COUNT_MAX
} = {}) {
  if (typeof execFile !== 'function') {
    throw new TypeError('createWorktreeSalvager: execFile 必须是函数')
  }
  if (typeof directGit?.isEnabled !== 'function' || typeof directGit?.refusal !== 'function') {
    throw new TypeError('createWorktreeSalvager: directGit 必须是 { isEnabled, refusal } 策略')
  }
  if (!Number.isFinite(maxDirtyCount) || maxDirtyCount <= 0) {
    throw new TypeError('createWorktreeSalvager: maxDirtyCount 必须是正数')
  }

  /** 一次 git 调用；成功回 stdout，失败原样抛给调用方分类（这里不吞错——吞了就分不出闸门/竞态/权限）。 */
  const call = async (cwd, args, timeoutMs) => {
    const result = await execFile('git', args, {
      cwd,
      timeout: timeoutMs,
      maxBuffer: STATUS_MAX_BUFFER,
      windowsHide: true
    })
    return typeof result?.stdout === 'string' ? result.stdout : ''
  }

  /** 闸门（先于一切校验）+ 路径来自任务记录。返回可直接当 cwd 用的绝对路径。 */
  const requireGateAndPath = async (worktreePath) => {
    if (!(await directGit.isEnabled())) {
      throw new SalvageError(
        directGit.refusal('git status/add/commit（fleet.action salvage 抢救未提交改动）'),
        'gate_closed'
      )
    }
    const cwd = typeof worktreePath === 'string' ? worktreePath.trim() : ''
    if (cwd === '') {
      throw new SalvageError(
        '抢救失败：任务记录里没有 worktreePath（工作树绝对路径未落库），本动作只在自己的工作树里写提交，不做任何路径猜测',
        'missing_worktree'
      )
    }
    return cwd
  }

  /** 目标守卫：这条路径必须是一座 git 工作树。目录不存在与「存在但不是仓库」给两句不同的话。 */
  const assertWorktree = async (cwd) => {
    let stdout = ''
    try {
      stdout = await call(
        cwd,
        ['--no-optional-locks', 'rev-parse', '--is-inside-work-tree'],
        readTimeoutMs
      )
    } catch (cause) {
      if (cause instanceof SalvageError) {throw cause}
      throw new SalvageError(
        isMissingDirectory(cause)
          ? `抢救失败：任务的工作树目录已不存在（${cwd}）。改动不在盘上就无从抢救（§37 取证：重派不会复用这一目录，也不会删它）`
          : `抢救失败：${cwd} 不是一座 git 工作树（git rev-parse --is-inside-work-tree 没有回 true：${failureSnippet(cause)}）`,
        isMissingDirectory(cause) ? 'missing_worktree' : 'not_a_worktree'
      )
    }
    if (stdout.trim() !== 'true') {
      throw new SalvageError(
        `抢救失败：${cwd} 在 git 里不被认作工作树（rev-parse 回 "${stdout.trim().slice(0, 40)}"）`,
        'not_a_worktree'
      )
    }
    return cwd
  }

  /** 读脏清单（计数 + 前若干条路径）。D48：`-uall` 让未跟踪按文件计，计数到 maxDirtyCount 即停。 */
  const readDirty = async (cwd) => {
    let stdout = ''
    try {
      stdout = await call(
        cwd,
        ['--no-optional-locks', 'status', '--porcelain', UNTRACKED_ALL_FLAG],
        readTimeoutMs
      )
    } catch (cause) {
      if (cause instanceof SalvageError) {throw cause}
      throw new SalvageError(
        `抢救失败：读工作树的未提交改动没成功（git status --porcelain：${failureSnippet(cause)}）——没有读到清单就不动手，任务状态未变`,
        'status_failed'
      )
    }
    const dirty = parsePorcelainStatus(stdout, maxDirtyCount)
    if (dirty === null) {
      throw new SalvageError(
        '抢救失败：git status 的输出读不懂（非字符串），宁可不动手，任务状态未变',
        'status_failed'
      )
    }
    return { dirty, files: parsePorcelainPaths(stdout, maxFiles) }
  }

  return {
    /**
     * 只读预检：闸门 → 路径 → 工作树守卫 → 脏清单。给「点了但什么都没做」的那几条分支提供
     * 与真提交路径完全一致的判定，避免 inspect 与 salvage 两套口径。
     * @param {{ worktreePath?: string|null }} input
     */
    async inspect(input = {}) {
      const cwd = await requireGateAndPath(input?.worktreePath)
      await assertWorktree(cwd)
      return await readDirty(cwd)
    },

    /**
     * 落一笔代提交。干净工作树 → `{ committed:false, dirty }`（不产生空 commit）；
     * 任何一步失败 → 抛 SalvageError，**已成功的 add 不回滚**（暂存区留着，重试即接着走）。
     * @param {{ worktreePath?: string|null, taskId?: string, origin?: string }} input
     *   `origin='turn_exhaustion'`（T-149）只换提交文案（带上「未评审」），git 行为一字不变。
     */
    async salvage(input = {}) {
      const cwd = await requireGateAndPath(input?.worktreePath)
      const taskId = typeof input?.taskId === 'string' ? input.taskId.trim() : ''
      if (!TASK_ID_RE.test(taskId)) {
        // 这条字符串要进 commit message（argv 位），也是审计里的点名对象；不是 `T-<n>` 形状就不动。
        throw new SalvageError(
          `抢救失败：任务 id "${taskId.slice(0, 40)}" 不是可用的提交署名（只接受 1..40 字符的字母数字与 . _ -）`,
          'bad_task_id'
        )
      }
      await assertWorktree(cwd)
      const { dirty, files } = await readDirty(cwd)
      if (dirty.total === 0) {return { committed: false, dirty, files }}

      try {
        await call(cwd, ['add', '-A', '--'], writeTimeoutMs)
      } catch (cause) {
        if (cause instanceof SalvageError) {throw cause}
        throw new SalvageError(
          `抢救失败：git add -A 没能暂存这些改动（${failureSnippet(cause)}）——常见原因是 index.lock 正被别的 git 占着；工作树未动，任务状态未变，可直接重试`,
          'add_failed'
        )
      }
      const { subject, body, message } = buildSalvageCommitMessage(
        taskId,
        dirty,
        resolveOrigin(input?.origin)
      )
      try {
        await call(cwd, ['commit', '-m', subject, '-m', body], writeTimeoutMs)
      } catch (cause) {
        if (cause instanceof SalvageError) {throw cause}
        throw new SalvageError(
          `抢救失败：git commit 被拒（${failureSnippet(cause)}）——改动已暂存但没落提交，任务状态未变；修掉原因后重试即可（钩子拦截不会被本插件绕过）`,
          'commit_failed'
        )
      }
      // 提交已经落地，这一步只是取 SHA：读不到也不能报「抢救失败」（那会诱导再点一次，而第二次是空转）。
      let commit = null
      try {
        commit = (
          await call(cwd, ['--no-optional-locks', 'rev-parse', '--short', 'HEAD'], readTimeoutMs)
        )
          .trim()
          .slice(0, 40)
      } catch {
        commit = null
      }
      return { committed: true, dirty, files, commit, subject, message }
    }
  }
}
