/**
 * PRD §4「隔离」的本地直连 git 例外开关（`allowLocalDirectGit`，声明在 orca-plugin.json 的
 * `contributes.settings`）。六个 worker 直连 git 点——host/git-diff.mjs（fleet.diff 分页）、
 * host/git-diffstat.mjs（看板改动统计）、github/pr.mjs（F-403 push）、
 * host/change-summary.mjs（D36 评审概要把 `base..HEAD` 压成一行）、
 * host/worktree-salvage.mjs（D46 抢救：`git add` + `git commit`，会**写工作树内容**）、
 * surface/recycle.mjs（D50 回收：`git worktree remove` + `git branch -d`，会**删工作树与分支**）——
 * 动手前先问本模块。
 *
 * WHY 模块自查，而不是 activate 里预检一次：worker 运行时不能 `import 'orca'`（`orca` 只提供类型，
 * 见 `src/main/plugins/workers/child-runtime/plugin-worker-orca-import.ts:7`），`orca.settings`
 * 只挂在 main.mjs 的 `activate(orca)` 参数上，而这六个工厂的生产调用点大多一个句柄都不传
 * （`worker/main.mjs:493`、`:581`、`worker/host/task-actions.mjs:193`）。闸门自持读取器后，
 * 接线只需 activate 里 bind 一行（`bindDirectGitPolicy(orca)`），六个模块自己就会拒绝。
 *
 * WHY fail-open（读不到设置 / 读抛错一律按 true）：读不到是宿主能力或接线缺失，不是用户关闸；
 * 若按 false 处理，旧宿主或未接线的 worker 会让 diff 面板与改动统计整块静默消失（打崩看板）。
 *
 * WHY 不缓存读取结果：`settings.get` 是本地宿主调用，比 spawn 一次 git 便宜得多；不缓存才能
 * 做到「在 Settings 里关掉，下一次 diff 立刻拒绝」，不必等 worker 重启。
 */

/** 设置键（orca-plugin.json `contributes.settings[0].key` 必须与它一字不差）。 */
export const DIRECT_GIT_SETTING_KEY = 'allowLocalDirectGit'

/**
 * 完整拒绝文案（给 `{ error }` / 抛错这类会整段显示的槽位）。
 * @param {string} action 被拦下的 git 动作（如 `git diff <base>...HEAD`）
 */
export function directGitRefusal(action) {
  return (
    `已关闭本地直连 git 例外（设置 "${DIRECT_GIT_SETTING_KEY}" = false，PRD §4 隔离）：` +
    `worker 不再直接执行 ${action}，请在该 workspace 的 orca 终端里运行同名命令查看结果`
  )
}

/**
 * 一行短文案：git-diffstat.mjs 的契约是 `TaskView.review.diffStat`（看板统计格里的一行短stat 摘要），
 * 长文案会把格子撑坏；返回 null 又会被 observer 当「计算失败」静默吞掉，违反「关掉要响亮拒绝」。
 */
export function directGitNotice() {
  return `本地直连 git 已关闭（设置 "${DIRECT_GIT_SETTING_KEY}"=false，PRD §4 隔离）`
}

/**
 * 一个开关读取器的策略封装。
 * @param {{ readSetting?: ((key: string) => unknown) | null }} [options]
 *   `readSetting` 返回 `false` 才算关闸（宿主按声明的 boolean 类型校验设置，其它形状是异常）；
 *   缺省 / 抛错 / 返回非 false 都算开（fail-open）。
 * @returns {{ isEnabled: () => Promise<boolean>, refusal: (action: string) => string, notice: () => string }}
 */
export function createDirectGitPolicy({ readSetting = null } = {}) {
  if (readSetting !== null && typeof readSetting !== 'function') {
    throw new TypeError('createDirectGitPolicy: readSetting 必须是函数或 null')
  }
  return {
    async isEnabled() {
      if (readSetting === null) {return true}
      let value
      try {
        value = await readSetting(DIRECT_GIT_SETTING_KEY)
      } catch {
        return true // fail-open：读设置失败属于宿主问题，不能顺手关掉今天的默认行为。
      }
      return value !== false
    },
    refusal: directGitRefusal,
    notice: directGitNotice
  }
}

/** 模块级读取器：bindDirectGitPolicy 写入；null = 未接线（默认策略按 fail-open 走）。 */
let boundReader = null

/**
 * 默认策略：注入点的兜底，六个直连模块未显式收到策略时都用它（走模块级绑定，可全局一处开关）。
 */
export const defaultDirectGitPolicy = createDirectGitPolicy({
  readSetting: () => (boundReader === null ? undefined : boundReader(DIRECT_GIT_SETTING_KEY))
})

/**
 * 把开关接到 worker 的 orca 句柄（`main.mjs` 的 `activate(orca)` 里调一次即可）。
 * @param {{ settings?: { get?: (key: string) => unknown } } | ((key: string) => unknown) | null} [orcaOrReader]
 *   worker 的 `orca`（用 `orca.settings.get`）、或任意 `(key) => value` 读取器、或 null 解绑。
 *   旧宿主缺 `settings.get` 时按未接线处理（fail-open），不抛错——activate 不能被设置面打断。
 */
export function bindDirectGitPolicy(orcaOrReader = null) {
  if (orcaOrReader === null || orcaOrReader === undefined) {
    boundReader = null
    return defaultDirectGitPolicy
  }
  if (typeof orcaOrReader === 'function') {
    boundReader = orcaOrReader
    return defaultDirectGitPolicy
  }
  const get = /** @type {{ settings?: { get?: unknown } }} */ (orcaOrReader).settings?.get
  boundReader =
    typeof get === 'function' ? (key) => /** @type {(k: string) => unknown} */ (get)(key) : null
  return defaultDirectGitPolicy
}

/**
 * 只绑读取器（测试与分步接线用），等价于 `bindDirectGitPolicy(fn)`。
 * @param {((key: string) => unknown) | null} [readSetting]
 */
export function bindDirectGitSettingsReader(readSetting = null) {
  return bindDirectGitPolicy(readSetting)
}

/** 当前是否已接线（诊断用：false 表示开关在生产路径上还没有数据源）。 */
export function isDirectGitPolicyBound() {
  return boundReader !== null
}
