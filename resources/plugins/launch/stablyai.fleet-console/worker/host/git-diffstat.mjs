/**
 * `git diff --shortstat <base>...HEAD` 的最小封装：给 TaskView.review.diffStat 用。
 *
 * 设计约束（M1 数据面）：
 * - spawn git（参数数组，不走 shell）：base 分支名含 `fleet-agent/…` 这类斜杠也安全；
 *   cwd = 任务 worktree 绝对路径（TaskRow.worktreePath，调度器派发后落库）。
 * - 任何失败（worktree 不存在 / base 缺失 / base 以 `-` 开头或含空白 / git 非零退出 / 超时 /
 *   git 不在 PATH）都返回 null，绝不抛错——快照组装不能被 git 打崩。
 * - 空输出（base..HEAD 无差异）也归一为 null：编辑器对 null 与空串同样留白。
 * - runGit 可注入（测试桩不真跑 git）；生产默认实现超时 5s、超时 kill 进程。
 * - PRD §4 隔离：这里是「worker 直连 workspace 文件系统」的三处之一，受 `allowLocalDirectGit`
 *   开关管（见 direct-git-policy.mjs）。关掉时返回 directGitNotice() 的一行短文案，不是 null——
 *   返回 null 会被 observer 当「算失败」静默留白，看板看不出是被关掉的。代价：非 null 会被
 *   observer 缓存到任务行变化为止，重新打开开关后该格要等任务行有动静（或 worker 重启）才刷新。
 */

import { spawn } from 'node:child_process'

import { defaultDirectGitPolicy } from './direct-git-policy.mjs'

/** 单次 git diff 的超时上限（毫秒）。 */
export const DEFAULT_GIT_DIFF_STAT_TIMEOUT_MS = 5000

/**
 * 默认 git 执行器：spawn('git', args, { cwd })，收集 stdout/stderr。
 * @param {string[]} args
 * @param {{ cwd: string, timeoutMs: number }} options
 * @returns {Promise<string>} 退出码 0 → stdout 文本；否则 reject（消息含退出码与 stderr 摘要）
 */
function spawnGit(args, { cwd, timeoutMs }) {
  return new Promise((resolve, reject) => {
    let child
    try {
      child = spawn('git', args, { cwd, windowsHide: true })
    } catch (error) {
      reject(error)
      return
    }
    let stdout = ''
    let stderr = ''
    let settled = false
    const finish = (fn, value) => {
      if (settled) {return}
      settled = true
      clearTimeout(timer)
      fn(value)
    }
    const timer = setTimeout(() => {
      if (settled) {return}
      settled = true
      try {
        child.kill('kill')
      } catch {
        /* 进程可能已退出 */
      }
      reject(new Error(`git diff 超时（${timeoutMs}ms）`))
    }, timeoutMs)
    child.stdout?.on('data', (chunk) => {
      stdout += String(chunk)
    })
    child.stderr?.on('data', (chunk) => {
      stderr += String(chunk)
    })
    child.on('error', (error) => {
      finish(reject, error)
    })
    child.on('close', (code) => {
      if (code === 0) {
        finish(resolve, stdout)
      } else {
        finish(
          reject,
          new Error(`git diff 退出码 ${code}${stderr.trim() ? `: ${stderr.trim()}` : ''}`)
        )
      }
    })
  })
}

/**
 * 创建 diffStat 提供器。
 * @param {{ runGit?: (args: string[], options: { cwd: string, timeoutMs: number }) => Promise<string>,
 *   timeoutMs?: number,
 *   directGit?: { isEnabled: () => Promise<boolean>, notice: () => string } }} [options]
 *   `runGit` 测试可注入（默认 spawn git）；`timeoutMs` 默认 5000；`directGit` 是
 *   `allowLocalDirectGit` 闸门（默认走模块级绑定，见 direct-git-policy.mjs）。
 * @returns {(input: { worktreePath?: string|null, base?: string|null }) => Promise<string|null>}
 *   成功 → `git diff --shortstat` 的一行摘要（trim 过，如 "2 files changed, 10 insertions(+)"）；
 *   无差异 / 任何失败 → null；闸门关掉 → 拒绝短文案。
 */
export function createGitDiffStat({
  runGit = spawnGit,
  timeoutMs = DEFAULT_GIT_DIFF_STAT_TIMEOUT_MS,
  directGit = defaultDirectGitPolicy
} = {}) {
  if (typeof runGit !== 'function') {
    throw new TypeError('createGitDiffStat: runGit 必须是函数')
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new TypeError('createGitDiffStat: timeoutMs 必须是正数')
  }
  if (typeof directGit?.isEnabled !== 'function' || typeof directGit?.notice !== 'function') {
    throw new TypeError('createGitDiffStat: directGit 必须是 { isEnabled, notice } 策略')
  }
  return async function getDiffStat({ worktreePath, base } = {}) {
    // 闸门先于参数校验：关掉的是一条通道，不是这一行的数据问题（observer 对 null 一律留白）。
    if (!(await directGit.isEnabled())) {return directGit.notice()}
    const cwd = typeof worktreePath === 'string' ? worktreePath.trim() : ''
    // base 是 rev（任务记录的 base 字段）：拒绝空值、选项注入与含空白的引用；`A...HEAD` 里的 A 必须是干净 rev。
    if (cwd === '') {return null}
    if (typeof base !== 'string' || base.trim() === '' || base.startsWith('-') || /\s/.test(base)) {
      return null
    }
    let out
    try {
      out = await runGit(['diff', '--shortstat', `${base}...HEAD`], { cwd, timeoutMs })
    } catch {
      return null
    }
    const text = typeof out === 'string' ? out.trim() : ''
    return text === '' ? null : text
  }
}
