/**
 * T-149：回合耗尽时自动抢救一次未提交的活（调度侧行为，不新增请求面）。
 *
 * 动因（真机账，见 docs/live-completeness-audit.md §13.1 / §14.7）：agent 把活干完了但回合耗尽
 * 没提交，库里落 `failed` + 0 提交 + 工作树一堆脏改动。`fleet.action salvage` 已经能干这活，
 * **但要人工点**——T-134 / T-141 等 4 例都是评审侧手工代提交才合进主线的，等于一整单的交付
 * 从 agent 的产出变成评审的产出。本模块把「人工点」变成「回合耗尽这一确定形状出现时自动做一次」。
 *
 * 三条红线（都是本模块的全部边界，放宽任何一条都比不做更坏）：
 *
 * 1. **触发条件是闭集**。只认 D19 的回合耗尽判据：`subtype === 'error_max_turns'` 或
 *    `terminal_reason === 'max_turns'`（真机样本 AU 1211 / EV #9566）。**刻意不**用
 *    `isHeadlessResultError`（`terminal_reason:'turn_limit'`、`subtype:'error_during_execution'`
 *    在它眼里都是错误，但都不是「跑满了轮次」）；更不扩到 timeout / agent_error / dispatch_failed——
 *    那些形状下工作树可能是半写的，抢下来反而有害。判据缺省（读不到证据）一律**不动手**：
 *    「没证据」与「有证据且是回合耗尽」不能长得一样。
 * 2. **动作 = 调现有内核**（host/worktree-salvage.mjs 的 `salvage()`，与 `fleet.action salvage`
 *    同一份），只多传一个 `origin:'turn_exhaustion'` 让提交写上「未评审」。本模块自己**从不**
 *    spawn git，所以 git 写通道仍然只有 D46 那一条。
 * 3. **脏判复用回收面那一把尺**（host/worktree-clean.mjs）。`git status --porcelain -uall` 会因
 *    LF→CRLF 归一化假脏（真机 agent-T-139）：写成「status 非空就抢」会凭空产生一笔只有换行差异
 *    的提交，那正是本单要治的反面。假脏态（`eolOnly`）在这里**跳过**，不像回收面那样补 force——
 *    抢救要的是「有真活」，不是「树能删」。
 *
 * 幂等（三层，缺任一层都还能剩两层，但三层都便宜）：
 * - 动手前扫时间线：本回合已有一条 `trigger='turn_exhaustion'` 的 salvage 事件就收手；
 * - 写事件带 D83 的 `dedupKey`（键含回合锚点），跨进程也拦得住；
 * - 内核自带「干净即 `committed:false`」：上一笔已经把改动提交掉了，重跑必然是空转。
 *
 * 回合锚点取**最近一条 `launched`** 的 runId（与 worker/main.mjs 的 D19 探针同口径：续跑会追加新的
 * launched，旧回合的抢救不该挡住新一轮）。锚点取不到时退回「本任务只允许一次」——方向偏保守，
 * 宁可少抢一次（人工还能点），不可重复抢。
 *
 * 状态机一字未动：本模块**从不** transitionTask。`failed` 保持 `failed`——「failed 但活已交付」
 * 是 D47 读侧投影的口径债（台账 §14.7 第 1 条），要单独议，不在这里偷偷改。
 *
 * 失败可见但不炸：任何异常（git 报错、工作树已消失、store 写不进去）都只落审计并返回结论，
 * 绝不把异常抛回收口路径（对齐 main.mjs 的 safeAudit / 伴生记录失败口径）。
 */

import { defaultDirectGitPolicy } from './direct-git-policy.mjs'
import { SALVAGE_EVENT_KIND, SALVAGE_ORIGINS } from './worktree-salvage.mjs'
import { createWorktreeCleanJudge } from './worktree-clean.mjs'
import { lastLaunchedEvent } from './launch-anchor.mjs'

/** 自动抢救的事件 actor / 干预署名（与人工 salvage 同 kind，靠这两个字段分辨谁做的决定）。 */
export const AUTO_SALVAGE_ACTOR = 'scheduler'
/** 事件与审计上的来源标记：人工点的那一笔没有这个键。 */
export const AUTO_SALVAGE_TRIGGER = 'turn_exhaustion'
/** 审计 kind（一条 attempt 一行，outcome 分档，看板/台账按 reason 数「为什么没抢」）。 */
export const AUTO_SALVAGE_AUDIT_KIND = 'task.auto_salvage'

/** D19 回合耗尽的闭集判据——新增成员必须先有真机样本，不许按前缀/包含匹配放宽。 */
export const TURN_EXHAUSTION_SUBTYPES = Object.freeze(['error_max_turns'])
export const TURN_EXHAUSTION_TERMINAL_REASONS = Object.freeze(['max_turns'])

/**
 * 审计 reason 的闭集（每次尝试恰好一条审计、一个 reason）。
 * `not_turn_exhaustion` 由调用方自己挡（本模块只在证据确凿时被叫到），留在这里是为了让台账
 * 能分辨「没进流程」与「进了但没东西可抢」。
 */
export const AUTO_SALVAGE_REASONS = Object.freeze([
  'not_turn_exhaustion',
  'bad_task',
  'no_worktree_path',
  'gate_closed',
  'already_salvaged',
  'worktree_clean',
  'eol_only',
  'probe_unavailable',
  'committed',
  'nothing_committed',
  'salvage_failed',
  'internal_error'
])

/** dedupKey 前缀（进 events.dedup_key，与 headlessDedupKey 同一张唯一索引，互不撞键）。 */
const DEDUP_PREFIX = 'auto-salvage'

/**
 * 闭集判据：这条证据是不是「回合耗尽」。
 * 只比字面量，不做大小写归一、不做前缀匹配——`error_max_tokens` 这种同族串必须判否。
 * @param {unknown} candidate transition detail / headless_result payload 一类的扁平对象
 * @returns {boolean}
 */
export function isTurnExhaustionEvidence(candidate) {
  if (candidate === null || typeof candidate !== 'object') {return false}
  const subtype = candidate.subtype
  const terminalReason = candidate.terminal_reason
  if (typeof subtype === 'string' && TURN_EXHAUSTION_SUBTYPES.includes(subtype)) {return true}
  return (
    typeof terminalReason === 'string' && TURN_EXHAUSTION_TERMINAL_REASONS.includes(terminalReason)
  )
}

/** 本回合锚点：最近一条 launched 的 run 归属（列优先，退回 payload），取不到即 null。 */
function roundAnchor(events) {
  const row = lastLaunchedEvent(events)
  if (row === null) {return null}
  const runId = row.runId ?? row.payload?.runId
  return typeof runId === 'string' && runId !== '' ? runId : null
}

/** 时间线里是否已有本回合的自动抢救事件（跨重启有效——事件行在库里，不在内存）。 */
function alreadySalvaged(events, anchor) {
  const rows = Array.isArray(events) ? events : []
  for (const event of rows) {
    if (event?.kind !== SALVAGE_EVENT_KIND) {continue}
    const payload = event.payload
    if (payload === null || typeof payload !== 'object') {continue}
    if (payload.trigger !== AUTO_SALVAGE_TRIGGER) {continue}
    if (anchor === null || payload.round !== anchor) {continue}
    return true
  }
  return false
}

/**
 * 创建自动抢救器。生产只给 store 就能跑（salvager / 脏判 / 闸门都取默认实现）。
 * @param {{ store: { listEvents?: (taskId: string) => Promise<object[]>, appendEvent?: Function,
 *     recordIntervention?: Function, appendAudit?: Function },
 *   salvager?: { salvage: (input: { worktreePath?: string, taskId?: string, origin?: string }) =>
 *     Promise<{ committed: boolean, dirty?: object, files?: string[], commit?: string|null,
 *       subject?: string, message?: string }> },
 *   judgeClean?: (worktreePath: string) => Promise<{ clean: boolean, eolOnly: boolean, reason: string|null }>,
 *   execFile?: Function, directGit?: { isEnabled: () => Promise<boolean>, refusal: (a: string) => string } }} [deps]
 * @returns {{ maybeSalvageOnTurnExhaustion: (task: object, evidence: unknown) =>
 *   Promise<{ skipped: boolean, outcome: string, reason: string, commit?: string|null }> }}
 */
export function createTurnExhaustionAutoSalvage({
  store,
  salvager = null,
  judgeClean = null,
  execFile = undefined,
  directGit = defaultDirectGitPolicy
} = {}) {
  if (!store || typeof store.appendEvent !== 'function') {
    throw new TypeError('createTurnExhaustionAutoSalvage: store 必须有 appendEvent')
  }
  const clean =
    typeof judgeClean === 'function'
      ? judgeClean
      : createWorktreeCleanJudge({ execFile, directGit })

  /** 审计/干预都是伴生通道：写不进去不许把抢救本身弄崩（也绝不影响已经发生的 failed 收口）。 */
  const bestEffort = async (fn, ...args) => {
    try {
      await fn?.(...args)
    } catch {
      // 记账通道失败不改已发生的 git 事实。
    }
  }

  const recordAudit = (task, result) =>
    bestEffort(store.appendAudit, AUTO_SALVAGE_AUDIT_KIND, {
      taskId: task.id,
      outcome: result.outcome,
      reason: result.reason,
      actor: AUTO_SALVAGE_ACTOR,
      ...(result.commit ? { commit: result.commit } : {}),
      ...(Number.isFinite(result.dirtyFiles) ? { dirtyFiles: result.dirtyFiles } : {}),
      ...(result.code ? { code: result.code } : {}),
      ...(result.branch ? { branch: result.branch } : {}),
      ...(result.worktreePath ? { worktreePath: result.worktreePath } : {}),
      ...(result.message ? { message: result.message.slice(0, 240) } : {})
    })

  return {
    /**
     * 回合耗尽的失败收口之后调一次。`evidence` 是这条 failed 迁移自己的证据
     * （transition detail：D19 的 subtype / terminal_reason / signal）。
     * 永不抛错：任何失败都归成 `{ skipped:true, reason }`。
     * @param {object} task store 任务行（需要 id 与 worktreePath）
     * @param {unknown} evidence 本次收口的取证字段
     */
    async maybeSalvageOnTurnExhaustion(task, evidence) {
      const taskId = typeof task?.id === 'string' ? task.id.trim() : ''
      if (taskId === '') {return { skipped: true, outcome: 'skipped', reason: 'bad_task' }}
      if (!isTurnExhaustionEvidence(evidence)) {
        // 非回合耗尽的形状根本不进流程、不落审计：timeout / dispatch_failed 每天都会有，
        // 给每条都写一行「没抢」会把台账淹掉。要数这类分布请看 transition 自己的 reason。
        return { skipped: true, outcome: 'skipped', reason: 'not_turn_exhaustion' }
      }
      const worktreePath = typeof task.worktreePath === 'string' ? task.worktreePath.trim() : ''
      const branch =
        typeof task.branch === 'string' && task.branch.trim() !== '' ? task.branch.trim() : null
      const finish = async (result) => {
        await recordAudit({ id: taskId, branch, worktreePath }, result)
        return { skipped: result.outcome !== 'committed', ...result }
      }
      try {
        if (worktreePath === '') {
          return await finish({ outcome: 'skipped', reason: 'no_worktree_path', branch })
        }
        // 闸门先于一切（含只读探针）：关着就不碰 git，只留一行「因闸门跳过」。
        if (!(await directGit.isEnabled())) {
          return await finish({ outcome: 'skipped', reason: 'gate_closed', branch, worktreePath })
        }
        let events = []
        try {
          events = (await store.listEvents?.(taskId)) ?? []
        } catch {
          events = []
        }
        const anchor = roundAnchor(events)
        if (alreadySalvaged(events, anchor)) {
          return await finish({
            outcome: 'skipped',
            reason: 'already_salvaged',
            branch,
            worktreePath
          })
        }
        const verdict = await clean(worktreePath)
        // 判据三态里只有「真脏」才动手（方向与回收面相反，因为代价不同：回收怕漏删，抢救怕假交付）。
        if (verdict?.eolOnly === true) {
          // status 有内容而 `git diff HEAD` 零字节 = LF→CRLF 归一化假脏。抢它等于凭空造一笔
          // 只有换行差异的提交——这正是 2.3 要防的回归，**绝不**照回收面那样补 force。
          return await finish({ outcome: 'skipped', reason: 'eol_only', branch, worktreePath })
        }
        if (verdict?.clean === true) {
          return await finish({
            outcome: 'skipped',
            reason: 'worktree_clean',
            branch,
            worktreePath
          })
        }
        if (verdict?.reason !== 'untracked_files' && verdict?.reason !== 'uncommitted_changes') {
          // 读不到脏清单（探针不可用 / 闸门外失败）= 没有证据，按「不动手」收口。
          return await finish({
            outcome: 'skipped',
            reason: 'probe_unavailable',
            branch,
            worktreePath
          })
        }
        if (salvager === null || typeof salvager.salvage !== 'function') {
          // 通道没接线时宁可明说「抢不了」，也不自己 spawn git（D46 那条通道是唯一写入口）。
          return await finish({
            outcome: 'failed',
            reason: 'salvage_failed',
            code: 'not_wired',
            branch,
            worktreePath
          })
        }
        let result = null
        try {
          result = await salvager.salvage({
            worktreePath,
            taskId,
            origin: SALVAGE_ORIGINS[1]
          })
        } catch (cause) {
          const code = typeof cause?.salvageCode === 'string' ? cause.salvageCode : 'git_failed'
          return await finish({
            outcome: 'failed',
            reason: 'salvage_failed',
            code,
            message: cause instanceof Error ? cause.message : String(cause),
            branch,
            worktreePath
          })
        }
        const dirtyTotal = Number.isFinite(result?.dirty?.total) ? result.dirty.total : null
        if (result?.committed !== true) {
          // 探针说脏、内核说没东西可提交（两次 status 之间被别的进程清掉）：如实记，不落事件。
          return await finish({
            outcome: 'skipped',
            reason: 'nothing_committed',
            dirtyFiles: dirtyTotal,
            branch,
            worktreePath
          })
        }
        const commit =
          typeof result.commit === 'string' && result.commit !== '' ? result.commit : null
        const files = Array.isArray(result.files) ? result.files : []
        const dirtyLabel =
          result.dirty?.truncated === true ? `至少 ${dirtyTotal ?? 0} 项` : `${dirtyTotal ?? 0} 项`
        const text =
          `回合耗尽自动抢救：已提交 ${dirtyLabel}未提交改动 → ${commit ? `commit ${commit}` : '一笔提交（HEAD 短 SHA 未取到）'} ` +
          `落在 ${branch ?? '该任务当前检出的分支'}；未评审、未 push，任务状态保持 failed`
        const payload = {
          taskId,
          trigger: AUTO_SALVAGE_TRIGGER,
          actor: AUTO_SALVAGE_ACTOR,
          outcome: 'committed',
          fromStatus: typeof task.status === 'string' ? task.status : null,
          round: anchor,
          commit,
          ...(branch === null ? {} : { branch }),
          worktreePath,
          ...(dirtyTotal !== null ? { dirtyFiles: dirtyTotal } : {}),
          ...(result.dirty?.truncated === true ? { dirtyTruncated: true } : {}),
          ...(files.length > 0 ? { files } : {}),
          subject: typeof result.subject === 'string' ? result.subject : null,
          text
        }
        // D83 写入幂等：撞键返回首行 + deduped:true，绝不落第二条（事件行与提交一样只该有一次）。
        const written = await store
          .appendEvent(taskId, SALVAGE_EVENT_KIND, payload, {
            source: AUTO_SALVAGE_ACTOR,
            ...(anchor === null ? {} : { runId: anchor }),
            dedupKey: `${DEDUP_PREFIX}|${taskId}|${anchor ?? 'no-run'}`
          })
          .catch(() => null)
        await bestEffort(store.recordIntervention, taskId, SALVAGE_EVENT_KIND, {
          ...payload,
          auto: true
        })
        if (written?.deduped === true) {
          // 提交已经落了一次（内核幂等），事件也已在时间线里——这一趟是重复触发，如实记。
          return await finish({
            outcome: 'skipped',
            reason: 'already_salvaged',
            commit,
            dirtyFiles: dirtyTotal,
            branch,
            worktreePath
          })
        }
        return await finish({
          outcome: 'committed',
          reason: 'committed',
          commit,
          dirtyFiles: dirtyTotal,
          branch,
          worktreePath
        })
      } catch (cause) {
        // 兜底：判据/探针/store 任何一处意外抛错，都不能顺着收口路径炸出去。
        return await finish({
          outcome: 'failed',
          reason: 'internal_error',
          message: cause instanceof Error ? cause.message : String(cause),
          branch,
          worktreePath
        })
      }
    }
  }
}
