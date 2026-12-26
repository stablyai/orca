/**
 * F-742 §2.1：WP3.2 收尾指令的两个常量——**零 import 的纯字符串叶子**。
 *
 * 为什么单独立一层：hooks 的兜底注入与 runner 的无头派发必须拼**同一份文本**——两侧的幂等判据都是
 * `includes(FLEET_WRAP_UP_MARKER)`，一旦有两份写法，「派发已拼、钩子没认出来又拼一遍」就会让收尾指令
 * 出现两次，runner 侧 `applyFleetWrapUp` 的幂等前提当场失效。
 *
 * 为什么住 `shared/`：常量原先单点在 hooks 侧，runner 只能反向 import，于是
 * `fleet-hooks ↔ orca-runner` 成环。`shared/` 是本插件模块图上**实测出度为 0** 的叶子层（三个既有
 * shared 模块都不 import 任何东西），放这里方向只剩 `hooks → 本文件 ← host`。本文件不得新增任何
 * import——那条前提由 `worker/observer/entry-module-graph.test.mjs` 的叶子断言钉着。
 *
 * 文案与搬迁前逐字节相同（含 `\n\n` 前缀与三个圈号）；运行时长度 161 就是「搬的过程没改文案」的判据。
 */

/** WP3.2 的「收尾指令」幂等标记：提示词里已经有它就再也不追加（钩子可能对同一次启动重跑）。 */
export const FLEET_WRAP_UP_MARKER = '【fleet 收尾】'

/**
 * 追加到 fleet 任务首轮提示词末尾的收尾指令。为什么需要它：F-401 的 `change_summary` 与
 * F-402 的 diff 都以「分支上有提交」为前提，真机 T-23 就是 agent 干完不提交、收口时零产物。
 * 禁令与 F-304 的护栏口径一致（不 push / 不开 PR / 不破坏性 git），F-403 的放行永远由人工点。
 */
export const FLEET_WRAP_UP_DIRECTIVE = `\n\n${FLEET_WRAP_UP_MARKER}收尾要求：① 把已完成的部分提交到当前分支（conventional commit 风格，可多次提交）；② 不要 push、不要开 PR、不要 force push 或 git reset --hard，放行由人工在看板点；③ 最后一句话说明改了什么、还差什么。没有全部做完也要先提交已完成的部分。`
