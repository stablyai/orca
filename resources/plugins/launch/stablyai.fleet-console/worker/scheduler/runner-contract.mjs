/**
 * RunnerPort 契约：scheduler → 宿主桥（agent 执行器）的接口定义。
 * 本文件只有类型，没有实现；实现者是后续的 host 桥（worker/host 接管后把任务接到
 * orca workspace/agent 的 TUI（底座 A）或无头 CLI（底座 B），见 PRD F-202/F-203）。
 *
 * 对接约定：
 * - launch/resume/cancel 均为异步；launch/resume 返回 { runId, paneKey? }。
 * - launch 抛错即"派发失败"：调度器会自己把任务 transitionTask('failed', { reason: 'launch_failed' })
 *   并 appendAudit，实现者无需做失败收口，只要如实抛错。
 * - resume 的 opts.answer 是驳回答复文本（F-206 答复续跑：复用同一 worktree 与会话，
 *   sessionId 不变或 --resume 生效）。超时自动续跑（F-301 × E6/决议 28·29②）从「另起一轮 launch」
 *   改为「复用原工作树」：调度层要么带 answer 走 resume（时间线里有会话锚点时），要么给 launch
 *   传 `reuseWorkspaceId` 让实现者在**既有** workspace 里重开一条终端——**任何情况下都不许
 *   新建工作树**（宿主撞名加 `-N` 后缀会把原树连同未提交改动一起变成孤儿）。
 *   复用工作树不等于复用 run：新一轮仍要新的墙钟起点与新的 --max-turns 回合预算。
 * - **D84 的锚点契约**：调度器为续跑轮写的 'launched' payload 带 `resumed: true`，runner 据此判断
 *   「本轮之后观测到的 session_id 必须等于锚点」——不一致即 `resume.session_lost`，且新 id 一律
 *   不得回流成下一轮的锚点（缺了这个标记，首轮 launch 的正常会话补记会被误判成续跑失败）。
 * - cancel 尽力而为：停止 agent/终端/进程树，但不改任务状态；任务状态机只归 store 管。
 * - **可选探针** `pollEvents` / `pollTaskEvents` / `pollDispatchFailures` / `pollUsage` /
 *   `pollGoneTerminals`（D84：terminal.read 连续若干 tick 失败且无新事件的判死候选，
 *   调度器据此迁 failed('terminal_gone')）：缺省即整条通道跳过，fake runner 不必实现。
 */

/** @typedef {import('../../shared/fleet-store-contract.mjs').TaskRow} TaskRow */

/**
 * launch / resume 的返回。
 * @typedef {Object} RunnerRunHandle
 * @property {string} runId 本次运行 id（调度器写入任务时间线 'launched' 事件）
 * @property {string} [paneKey] orca workspace/pane 标识（可选；供"聚焦终端"动作定位）
 */

/** @typedef {(task: TaskRow & { reuseWorkspaceId?: string|null }) => Promise<RunnerRunHandle>} RunnerLaunch */
/** @typedef {(task: TaskRow, opts?: { answer?: string }) => Promise<RunnerRunHandle>} RunnerResume */
/** @typedef {(task: TaskRow) => Promise<void>} RunnerCancel */
/**
 * 关闭某任务「全部已记录」的 fleet 终端（D21）。返回值里 closed/failed 如实反映每个 paneKey 的
 * 结果；实现必须永不抛错（单终端失败收进 failed 即可）。paneKeys 缺省时实现自己从时间线收集。
 * @typedef {(task: TaskRow, opts?: { paneKeys?: string[] }) => Promise<{
 *   closed: string[], failed: Array<{ paneKey: string, reason: string }> }>} RunnerCloseTaskTerminals
 */

/**
 * @typedef {Object} RunnerPort
 * @property {RunnerLaunch} launch 派发一次全新 run（调度器 tick 的唯一派发入口）
 * @property {RunnerResume} resume 带答复续跑已有 run（人工 answer/resume 动作由宿主层调用）
 * @property {RunnerCancel} cancel 停止任务对应的 agent/pane（暂停、撤回等宿主动作）
 * @property {RunnerCloseTaskTerminals} [closeTaskTerminals] **可选**：收口/多轮续跑时关闭本任务
 *   全部已记录 fleet 终端。缺省时调用方退化为旧行为（cancel / 只关最后一条 paneKey）。
 */
