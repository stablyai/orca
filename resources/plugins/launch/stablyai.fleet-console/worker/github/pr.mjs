/**
 * GitHub fork+PR 通道（PRD WP3.4「放行」的 fork+PR 部分）：评审通过后把任务分支 push 到
 * fork 并向上游开 PR。纯模块 + 依赖注入（fetch / execFile），无全局副作用，测试全 mock。
 *
 * # 上游约定（DeepTutor 管道，2026-12）
 * - upstream = HKUDS/DeepTutor，base 必须是 dev 分支；
 * - fork = wmym/DeepTutor，head 是 fleet-agent/agent-<taskId> 分支（真机 M1 已建出）；
 * - head 形如 "wmym:fleet-agent/agent-T-31"（GitHub 跨 fork PR 的 owner:branch 记法）。
 *
 * # 凭据处理（最重要约束：token 永不落盘 / 永不进 DB / 永不进 git config / 永不进日志）
 * - token 由调用方（task-actions 的 githubTokenProvider 注入点）运行时提供，本模块只在内存持有；
 * - git push：URL 作为位置参数传给 `git push`（不建 remote、不写 .git/config），URL 不含 token；
 *   凭据用进程级注入——env GH_TOKEN + 内联 credential helper（`-c credential.helper=...`，
 *   helper 片段里只引用 $GH_TOKEN 环境变量，argv 与磁盘上均无 token 明文）；先 `-c
 *   credential.helper=`（空值重置 helper 链，屏蔽系统/全局 helper）再挂内联 helper；
 *   GIT_TERMINAL_PROMPT=0 保证凭据失败时快速报错而不是挂起等终端输入；
 * - GitHub API：token 只出现在 POST 请求头 Authorization（走网络所必需），错误消息一律经
 *   redact() 脱敏后才对外抛出/落 audit。
 * - PRD §4 隔离：`git push` 是本模块里「worker 直连 workspace 文件系统」的那一处，受
 *   `allowLocalDirectGit` 开关管（见 worker/host/direct-git-policy.mjs）。关掉时在**任何校验与
 *   任何网络调用之前**抛错：push 是 PR 的第一步，push 被关就不该出现「token 缺失」这类把人往
 *   配 token 上带的提示，也不该留下只有上游可见、本地分支却没推上去的半截 PR。
 */

import { execFile as nodeExecFile } from 'node:child_process'
import { promisify } from 'node:util'

import { defaultDirectGitPolicy } from '../host/direct-git-policy.mjs'

/** GitHub REST API 根地址（生产）。 */
export const GITHUB_API_BASE = 'https://api.github.com'
/** PR 标题长度上限（上游约定 ≤70 字符）。 */
export const MAX_PR_TITLE_LENGTH = 70
/** GitHub API 版本头。 */
const GITHUB_API_VERSION = '2022-11-28'

/** promisify 后的 execFile：返回 { stdout, stderr }，非零退出码 reject（Error.message 含命令行与 stderr）。 */
const execFileP = promisify(nodeExecFile)

/**
 * 内联 credential helper 片段：sh 函数，输出 username/password 两行给 git。
 * 只引用环境变量 GH_TOKEN——argv 里没有 token 明文（token 只在子进程 env 里）。
 * username 用 GitHub PAT over HTTPS 的约定账户名 x-access-token。
 */
const CREDENTIAL_HELPER_SNIPPET =
  '!f() { echo "username=x-access-token"; echo "password=${GH_TOKEN}"; }; f'

/**
 * 从标题里解析首个 `#<数字>` issue 引用；解析不到返回 null。
 * @param {unknown} title
 * @returns {string|null} issue 号（数字字符串，不带 '#'）
 */
export function parseIssueRef(title) {
  if (typeof title !== 'string') {return null}
  const match = title.match(/#(\d+)/)
  return match ? match[1] : null
}

/**
 * PR 标题截断：trim 后 ≤ max（默认 70）字符，超长截 67 字符加省略号。
 * @param {unknown} title
 * @param {number} [max]
 */
export function clampPrTitle(title, max = MAX_PR_TITLE_LENGTH) {
  const text = typeof title === 'string' ? title.trim() : ''
  if (text.length <= max) {return text}
  const limit = Math.max(0, max - 1)
  return `${text.slice(0, limit)}…`
}

/**
 * 从任务 prompt 提炼改动说明：压平空白后取前 200 字符（提炼是占位口径，
 * 无网络拿不到上游 PR 模板原文，正文按 Fixes/改动/测试/清单 结构生成）。
 * @param {unknown} prompt
 */
function summarizePrompt(prompt) {
  const text = typeof prompt === 'string' ? prompt.replace(/\s+/g, ' ').trim() : ''
  if (text === '') {return '（任务 prompt 为空，无改动说明）'}
  return text.length > 200 ? `${text.slice(0, 200)}…` : text
}

/**
 * 生成 PR 正文：`Fixes #<issue>`（issue 解析不到就省略）+ 改动说明（从 prompt 提炼）+
 * 测试说明 + 标准清单。清单是按上游常见 PR 模板结构合成的占位（拿不到模板原文）。
 * @param {{ taskTitle: unknown, prompt: unknown, issueNumber: string|null,
 *   headBranch: string, baseBranch: string }} input
 * @returns {string}
 */
export function buildPrBody({ taskTitle, prompt, issueNumber, headBranch, baseBranch }) {
  const lines = []
  if (issueNumber) {
    lines.push(`Fixes #${issueNumber}`, '')
  }
  lines.push(
    '## 改动说明',
    `任务「${typeof taskTitle === 'string' ? taskTitle.trim() : ''}」：${summarizePrompt(prompt)}`,
    ''
  )
  lines.push(
    '## 测试说明',
    `- 改动在 fork 分支 \`${headBranch}\`（基线 \`${baseBranch}\`）上已完成本地单元测试`,
    '- 上游 CI 与集成回归结果以 PR checks 为准',
    ''
  )
  lines.push(
    '## 清单',
    '- [x] 改动已提交到 fork 分支',
    '- [x] 本地单元测试通过',
    '- [ ] CI 通过',
    '- [ ] 已确认对 base 分支无回归'
  )
  return lines.join('\n')
}

/**
 * 脱敏：把文本里出现的 token 全部替换为 [redacted]（错误消息落 audit/返回给编辑器前的兜底）。
 * @param {string} token
 * @param {unknown} text
 */
function redact(token, text) {
  const s = String(text ?? '')
  if (!token) {return s}
  return s.split(token).join('[redacted]')
}

/**
 * @param {unknown} value
 * @returns {string|null} 非空白字符串原样返回，否则 null
 */
const nonEmptyString = (value) =>
  typeof value === 'string' && value.trim().length > 0 ? value : null

/**
 * 校验 upstreamRepo / forkOwner 的 owner/name 形状（字母数字 . _ -，且首字符必须字母数字）。
 * 首字符那一条是argv 面的第二道闸：D45 之后这些值来自运行期 KV（人工可改），`-…` 开头
 * 或 `..` 这种 git 会另有含义的形状不能只靠上游 pr-map 的闭集校验兜住。
 * @param {string} value
 */
const safeRepoRef = (value) => /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value) && !value.includes('..')

/**
 * 校验 git ref 安全性：非空、不以 '-' 开头、不含空白 / '..' / 控制字符（避免被当选项或注入 refspec）。
 * @param {string} ref
 */
const safeRef = (ref) => !ref.startsWith('-') && !/[\s]|\.\./.test(ref) && !/[\x00-\x1f]/.test(ref)

/**
 * 创建 createPullRequest 处理器（依赖注入工厂）。
 * @param {{ fetch?: typeof fetch, execFile?: (file: string, args: string[], options?: object)
 *   => Promise<{ stdout: string, stderr: string }>, apiBase?: string,
 *   directGit?: { isEnabled: () => Promise<boolean>, refusal: (action: string) => string } }} [deps]
 *   fetch / execFile 注入点（测试 mock；生产用全局 fetch 与 promisify(execFile)），
 *   apiBase 仅测试可覆盖，`directGit` 是 `allowLocalDirectGit` 闸门（默认走模块级绑定）。
 * @returns {(input: {
 *   token: string, upstreamRepo: string, forkRepo: string, headBranch: string,
 *   baseBranch: string, title: string, body: string, worktreePath: string
 * }) => Promise<{ prUrl: string, prNumber: number }>} 成功返回 PR 页面 URL 与编号；
 *   网络 / HTTP / push 失败抛带上下文的 Error（消息已脱敏，不含 token）；
 *   闸门关掉抛 `allowLocalDirectGit` 拒绝文案（不 push、不开 PR）。
 */
export function createPullRequest(deps = {}) {
  const fetchFn = typeof deps.fetch === 'function' ? deps.fetch : globalThis.fetch
  const execFileFn = typeof deps.execFile === 'function' ? deps.execFile : execFileP
  const apiBase =
    typeof deps.apiBase === 'string' && deps.apiBase !== '' ? deps.apiBase : GITHUB_API_BASE
  const directGit = deps.directGit ?? defaultDirectGitPolicy
  if (typeof fetchFn !== 'function' || typeof execFileFn !== 'function') {
    throw new TypeError('createPullRequest: deps.fetch / deps.execFile 必须是可调用函数')
  }
  if (typeof directGit?.isEnabled !== 'function' || typeof directGit?.refusal !== 'function') {
    throw new TypeError('createPullRequest: deps.directGit 必须是 { isEnabled, refusal } 策略')
  }

  return async function createPullRequestOnce(input) {
    if (!(await directGit.isEnabled())) {
      throw new Error(`createPullRequest: ${directGit.refusal('git push（fork+PR 通道的第一步）')}`)
    }
    const params = typeof input === 'object' && input !== null ? input : {}
    const token = nonEmptyString(params.token)
    if (token === null) {
      throw new Error(
        'createPullRequest: token 缺失（githubTokenProvider 未配置或返回空），无法创建 PR'
      )
    }
    const upstreamRepo = nonEmptyString(params.upstreamRepo)
    if (
      upstreamRepo === null ||
      !upstreamRepo.includes('/') ||
      upstreamRepo.split('/').some((part) => !safeRepoRef(part))
    ) {
      throw new Error(
        `createPullRequest: upstreamRepo 必须是 "owner/name" 形状（收到 ${JSON.stringify(params.upstreamRepo ?? null)}）`
      )
    }
    const forkRepo = nonEmptyString(params.forkRepo)
    if (
      forkRepo === null ||
      !forkRepo.includes('/') ||
      forkRepo.split('/').some((part) => !safeRepoRef(part))
    ) {
      throw new Error(
        `createPullRequest: forkRepo 必须是 "owner/name" 形状（收到 ${JSON.stringify(params.forkRepo ?? null)}）`
      )
    }
    const forkOwner = forkRepo.split('/')[0]
    const headBranch = nonEmptyString(params.headBranch)
    const baseBranch = nonEmptyString(params.baseBranch)
    if (headBranch === null || !safeRef(headBranch)) {
      throw new Error(
        `createPullRequest: headBranch 必须是安全的非空分支名（收到 ${JSON.stringify(params.headBranch ?? null)}）`
      )
    }
    if (baseBranch === null || !safeRef(baseBranch)) {
      throw new Error(
        `createPullRequest: baseBranch 必须是安全的非空分支名（收到 ${JSON.stringify(params.baseBranch ?? null)}）`
      )
    }
    const title = typeof params.title === 'string' ? params.title.trim() : ''
    if (title === '' || title.length > MAX_PR_TITLE_LENGTH) {
      throw new Error(
        `createPullRequest: title 必须是 1..${MAX_PR_TITLE_LENGTH} 字符的字符串（收到 ${title.length} 字符）`
      )
    }
    const body = typeof params.body === 'string' ? params.body : null
    if (body === null) {
      throw new Error('createPullRequest: body 必须是字符串')
    }
    const worktreePath = nonEmptyString(params.worktreePath)
    if (worktreePath === null) {
      throw new Error(
        'createPullRequest: worktreePath 缺失（任务记录没有可用的 worktree 绝对路径），无法 push head 分支'
      )
    }

    // push 直推 fork 全名（fork 仓库名可能与上游不同）；head 跨 fork 记法用 fork owner。
    const pushUrl = `https://github.com/${forkRepo}.git`

    // ── 1) push head 分支到 fork：URL 走位置参数（不建 remote、不写 .git/config），
    //    凭据只在子进程 env（GH_TOKEN），argv / config / 磁盘上均无 token。
    //    **不加 `--no-verify`**：目标仓库自己的 pre-push 钩子是它的准入门槛，
    //    自动化不该绕过。钩子失败 → 抛错 → approve 返回 prError 并记 audit，任务不卡住。
    const pushArgs = [
      '-C',
      worktreePath,
      '-c',
      'credential.helper=',
      '-c',
      CREDENTIAL_HELPER_SNIPPET,
      'push',
      pushUrl,
      `refs/heads/${headBranch}:refs/heads/${headBranch}`
    ]
    const pushEnv = {
      ...globalThis.process?.env,
      GH_TOKEN: token,
      GIT_TERMINAL_PROMPT: '0'
    }
    try {
      await execFileFn('git', pushArgs, {
        cwd: worktreePath,
        env: pushEnv,
        windowsHide: true
      })
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause)
      throw new Error(
        `createPullRequest: git push 到 fork ${forkRepo} 失败（branch=${headBranch}）: ${redact(token, detail)}`,
        { cause: cause instanceof Error ? cause : undefined }
      )
    }

    // ── 2) POST /repos/{upstream}/pulls：head 用跨 fork 记法 "owner:branch"。
    let res
    try {
      res = await fetchFn(`${apiBase}/repos/${upstreamRepo}/pulls`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'Content-Type': 'application/json',
          'X-GitHub-Api-Version': GITHUB_API_VERSION,
          'User-Agent': 'fleet-console-worker'
        },
        body: JSON.stringify({
          title,
          body,
          head: `${forkOwner}:${headBranch}`,
          base: baseBranch
        })
      })
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause)
      throw new Error(
        `createPullRequest: POST ${apiBase}/repos/${upstreamRepo}/pulls 网络失败: ${redact(token, detail)}`,
        { cause: cause instanceof Error ? cause : undefined }
      )
    }

    const responseText = await res.text().catch(() => '')
    let responseBody = {}
    try {
      responseBody = responseText === '' ? {} : JSON.parse(responseText)
    } catch {
      responseBody = {}
    }
    if (!res.ok) {
      // GitHub 的错误 message 不含调用方凭据，但仍经 redact 兜底；截断避免 audit 膨胀。
      const apiMessage =
        typeof responseBody?.message === 'string' ? responseBody.message : responseText
      throw new Error(
        `createPullRequest: GitHub API HTTP ${res.status}（POST /repos/${upstreamRepo}/pulls，head=${forkOwner}:${headBranch}，base=${baseBranch}）: ${ 
          redact(token, apiMessage).slice(0, 300)}`
      )
    }
    const prNumber = Number(responseBody?.number)
    if (!Number.isFinite(prNumber) || prNumber <= 0) {
      throw new Error(
        `createPullRequest: GitHub API 返回 2xx 但缺少合法的 PR number（head=${forkOwner}:${headBranch}）`
      )
    }
    const prUrl =
      typeof responseBody?.html_url === 'string' && responseBody.html_url !== ''
        ? responseBody.html_url
        : `${apiBase}/${upstreamRepo}/pull/${prNumber}`
    return { prUrl, prNumber }
  }
}
