/**
 * 工作树「有没有真未提交改动」的**唯一判据**（从 worker/surface/recycle.mjs 的 worktreeClean 抽出，
 * 语义逐字不变；抽取动因见下）。
 *
 * 为什么要单独成模块：这条判据有两个调用方，且两者的代价方向相反——
 * - D50 回收：判错成「干净」会删掉带活的工作树；
 * - T-149 回合耗尽自动抢救：判错成「脏」会凭空落一笔只有换行差异的提交。
 * 两处各写一遍简易 status 判断，迟早只修一边。真机陷阱（agent-T-139 实测）：
 * `git status --porcelain -uall` 会因 LF→CRLF 归一化（以及 `--no-optional-locks` 下无法回写刷新过的
 * index）把文件报成已修改，而 `git diff HEAD` 输出是**零字节**。
 *
 * 口径 = status 有内容**且**（存在未跟踪条目 或 `git diff --quiet HEAD` 非零）才算脏。
 * 用 `HEAD` 而不是裸 `--quiet`（工作树 vs 索引）是为了把「已 add 未 commit」也算成未提交改动——
 * 那一半在裸 `--quiet` 下是干净的。
 *
 * `eolOnly:true` 是**独立的第三态**，既不是「干净」也不是「真脏」：status 有内容而 diff 为空。
 * 调用方要区分它（回收据此才允许 `worktree remove --force` 的补档；抢救据此**不动手**，
 * 因为抢一个只有换行差异的提交等于伪造交付）。
 *
 * 脏读数一律走 host/git-diff.mjs 的 createWorktreeDirtyProbe（D48/D53 的 `-uall` 计数与下界口径），
 * 本模块不自己 spawn `git status`——数脏只留一把尺。
 */

import { execFile as execFileCallback } from 'node:child_process'
import { promisify } from 'node:util'

import { createWorktreeDirtyProbe } from './git-diff.mjs'

const defaultExecFile = promisify(execFileCallback)

/** 判脏的枚举 reason（新增必须同步两侧调用方的点名用例）。 */
export const WORKTREE_DIRTY_REASONS = Object.freeze([
  'probe_unavailable',
  'untracked_files',
  'uncommitted_changes'
])

/** `git diff --quiet HEAD` 的单次读超时（与回收面同量级：只读命令，卡住就按读不到）。 */
export const WORKTREE_CLEAN_READ_TIMEOUT_MS = 8_000

/**
 * 组装判据。两个依赖各自单一职责：
 * - `probe({ worktreePath })` → `{ total, untracked?, truncated? }|null`（脏清单读数，读不到给 null）；
 * - `git diff --quiet HEAD --` 的退出码（ok=退出 0，code=非零退出码，其余形状按「读不到」处理）。
 * 不注入 probe 时用 createWorktreeDirtyProbe 现造一个（走同一把 allowLocalDirectGit 闸门）；
 * 不注入 execFile 时用 node:child_process 的真实现。
 * @param {{ probe?: ((input: { worktreePath: string }) => Promise<object|null>)|null,
 *   execFile?: (file: string, args: string[], options?: object) => Promise<{ stdout?: unknown }>,
 *   directGit?: { isEnabled: () => Promise<boolean> }, readTimeoutMs?: number }} [deps]
 * @returns {(worktreePath: string) => Promise<{ clean: boolean, eolOnly: boolean, reason: string|null }>}
 */
export function createWorktreeCleanJudge({
  probe = null,
  execFile = defaultExecFile,
  directGit = undefined,
  readTimeoutMs = WORKTREE_CLEAN_READ_TIMEOUT_MS
} = {}) {
  if (typeof execFile !== 'function') {
    throw new TypeError('createWorktreeCleanJudge: execFile 必须是函数')
  }
  const readDirty =
    typeof probe === 'function' ? probe : createWorktreeDirtyProbe({ execFile, directGit })

  /** `git diff --quiet HEAD --`：非零退出是**答案**（真有差异），不是异常；只有读不到才算未知。 */
  const readDiffQuiet = async (worktreePath) => {
    try {
      const result = await execFile(
        'git',
        ['--no-optional-locks', 'diff', '--quiet', 'HEAD', '--'],
        { cwd: worktreePath, timeout: readTimeoutMs, maxBuffer: 4 * 1024 * 1024, windowsHide: true }
      )
      return { ok: true, code: 0, stdout: typeof result?.stdout === 'string' ? result.stdout : '' }
    } catch (cause) {
      const code = typeof cause?.code === 'number' ? cause.code : null
      return { ok: false, code, stdout: typeof cause?.stdout === 'string' ? cause.stdout : '' }
    }
  }

  /**
   * @param {string} worktreePath
   * @returns {Promise<{ clean: boolean, eolOnly: boolean, reason: string|null }>}
   */
  return async function judgeWorktreeClean(worktreePath) {
    let dirty = null
    try {
      dirty = await readDirty({ worktreePath })
    } catch {
      dirty = null
    }
    const total = Number.isFinite(dirty?.total) ? Math.trunc(dirty.total) : null
    if (dirty === null || typeof dirty !== 'object' || total === null) {
      return { clean: false, eolOnly: false, reason: 'probe_unavailable' }
    }
    if (total === 0) {return { clean: true, eolOnly: false, reason: null }}
    // 数到护栏上限就停：这条树**肯定**不干净（≥total 项），而截断之后的未跟踪条目还没看到，
    // 不能凭「已数到的部分没有 ??」就判干净。
    if (dirty.truncated === true) {
      return { clean: false, eolOnly: false, reason: 'uncommitted_changes' }
    }
    if (Number.isFinite(dirty.untracked) && dirty.untracked > 0) {
      return { clean: false, eolOnly: false, reason: 'untracked_files' }
    }
    // status 有内容但可能是假的（LF→CRLF / 无法回写 index 的 stat 脏）：问一次 diff 到底有没有内容。
    const res = await readDiffQuiet(worktreePath)
    if (res.ok) {return { clean: true, eolOnly: true, reason: null }}
    if (res.code === 1) {return { clean: false, eolOnly: false, reason: 'uncommitted_changes' }}
    return { clean: false, eolOnly: false, reason: 'probe_unavailable' }
  }
}
