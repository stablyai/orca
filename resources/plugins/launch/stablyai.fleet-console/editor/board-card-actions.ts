/**
 * F-726 第 4 轮 §2.2：board.tsx 的 0-indent「卡片动作族」整族逐字搬进这里（逐字证明见
 * board-card-actions.test.ts 的 sha256 断言）。
 *
 * 八个成员本来就是模块级纯函数 / 私有常量，搬过来缩进层级没变，函数体连 doc 注释一个字节都没改，
 * 只给 board.tsx 真正消费的四个加 export，外加 `CardActionSpec`（PRD §2.2 点名的动作类型面）。
 * CANCELLABLE_STATUSES / CANCEL_ACTION / SALVAGE_ACTION 只服务 cardActionsFor，留在本模块私有。
 *
 * 本模块零 import：动作判定只看传进来的 status / card 字段，不碰桥、不碰 DOM、不持状态（F-718）。
 * 带 setTimeout 的 copyToClipboard、以及服务 mount 闭包态的 CancelScope / DiffViewState /
 * CleanupViewState 都**故意**留在 board.tsx，没跟着搬。
 * BOARD_RECYCLABLE_STATUSES 与 worker/surface/cleanup.mjs、src/mini-projection.mjs 的三方同源
 * 是行为对拍（board.test.tsx），名单在这里只有一份。
 */

/** 卡片/抽屉快捷动作按钮的统一形状。 */
export type CardActionSpec = {
  action: string
  label: string
  className: string
  /** data-testid 后缀：卡片按钮 = `card-<test>-<taskId>`。 */
  test: string
  /** payload 需要文本的动作（inject）由抽屉承接：卡片点击只开抽屉，不发请求。 */
  opensDrawer?: boolean
  /** 二次确认的动作（取消）：首点只武装成「确认取消」，再点才发请求（见 activateCancel）。 */
  twoStep?: boolean
}

/**
 * done / failed 之后才摆「回收」区。口径与 worker/surface/cleanup.mjs 的
 * RECYCLABLE_STATUSES、src/mini-projection.mjs 的 RECYCLABLE_STATUSES 三方同源——
 * board.test.tsx 有对拍测试钉死（改一边不改另一边即红）。
 */
export const BOARD_RECYCLABLE_STATUSES: ReadonlySet<string> = new Set(['done', 'failed'])

/**
 * 状态 → 卡片快捷动作（M1 派发闭环，动作语义对齐 worker/host/task-actions.mjs 的状态迁移表）：
 * - pending_approval：批准（approve→queued）/ 驳回（reject→failed）/ 取消（cancel→failed）
 * - running：暂停（pause→paused）/ 注入（注入文本在详情抽屉里输，卡片按钮只负责开抽屉）/ 取消
 * - paused：续跑（resume→queued；带答复续跑在抽屉里输入文本后点「续跑」走 answer）/ 取消
 * - wait_review：通过（approve→done）/ 驳回（reject→failed）/ 抢救改动（D46，概要说「另有 N 个
 *   未提交改动」时不必再人工进终端补提交）/ 取消
 * - queued：取消（派发是自动的，取消是唯一人工入口）
 * - failed：重试（resume→queued，F-404 的人工续跑入口）/ 带答复重试（answer，均不注入终端——
 *   进程已退，答复随入队迁移落 detail.text 由调度器取用）/ 抢救改动（D46 salvage，落笔但不改状态，
 *   排在重试**前面**：先抢救再重跑，§37 证明重派不会继承这份脏改动）；failed 已终态，无取消
 * - done：无卡片级动作（终点）；D46 也刻意不给 done 抢救——done 是人工按当时内容放行的存档态
 * 取消不可逆（worker 关停已启动终端），标记 twoStep：首点只武装成「确认取消」，再点才发请求。
 */
const CANCELLABLE_STATUSES = new Set([
  'pending_approval',
  'queued',
  'running',
  'paused',
  'wait_review'
])

/** 取消按钮：首点武装、再点发请求（twoStep，见 activateCancel）；首态保持低调 ghost。 */
const CANCEL_ACTION: CardActionSpec = {
  action: 'cancel',
  label: '取消',
  className: 'btn ghost',
  test: 'cancel',
  twoStep: true
}

/** 抢救按钮（D46）：幂等、不改状态、不 push，所以不需要两步确认（与 cancel 的不可逆区分开）。 */
const SALVAGE_ACTION: CardActionSpec = {
  action: 'salvage',
  label: '抢救改动',
  className: 'btn ghost',
  test: 'salvage'
}

export function cardActionsFor(status: string): CardActionSpec[] {
  const actions: CardActionSpec[] = []
  switch (status) {
    case 'pending_approval':
      actions.push(
        { action: 'approve', label: '批准', className: 'btn success', test: 'approve' },
        { action: 'reject', label: '驳回', className: 'btn danger', test: 'reject' }
      )
      break
    case 'running':
      actions.push(
        { action: 'pause', label: '暂停', className: 'btn ghost', test: 'pause' },
        {
          action: 'inject',
          label: '注入',
          className: 'btn ghost',
          test: 'inject',
          opensDrawer: true
        }
      )
      break
    case 'paused':
      // F-711：答复 = 抽屉里那条既有的 answer 通道（文本在抽屉里输，留空则「续跑」退回 resume），
      // 与 running 的注入、failed 的带答复重试同一个 opensDrawer 口径——不新增任何动作。
      actions.push(
        { action: 'resume', label: '续跑', className: 'btn ghost', test: 'resume' },
        {
          action: 'answer',
          label: '答复',
          className: 'btn ghost',
          test: 'answer',
          opensDrawer: true
        }
      )
      break
    case 'failed':
      // 抢救排在重试前：重派会另开 `-N` 目录、不继承这棵脏树（§37），先落笔再重跑才不丢活。
      actions.push(
        SALVAGE_ACTION,
        { action: 'resume', label: '重试', className: 'btn ghost', test: 'retry' },
        {
          action: 'answer',
          label: '带答复重试',
          className: 'btn ghost',
          test: 'retry-answer',
          opensDrawer: true
        }
      )
      break
    case 'wait_review':
      actions.push(
        { action: 'approve', label: '通过', className: 'btn success', test: 'pass' },
        { action: 'reject', label: '驳回', className: 'btn danger', test: 'reject' },
        SALVAGE_ACTION
      )
      break
    default:
      break
  }
  // 可取消状态统一追加取消（queued 无其它动作，取消是它唯一的按钮）；done/failed 等终态不给。
  if (CANCELLABLE_STATUSES.has(status)) {
    actions.push(CANCEL_ACTION)
  }
  return actions
}

/**
 * 这张卡是不是在等人（F-711 的 答复 / 聚焦终端 落点判据）：熔断暂停，或快照挂了 needsYou
 * （observer 只在 pending_approval / paused 上推导 needsYou，见 worker/observer/observer.mjs）。
 */
export function awaitsOperator(card: { status: string; needsYou?: unknown }): boolean {
  return card.status === 'paused' || (typeof card.needsYou === 'object' && card.needsYou !== null)
}

/** 有没有可聚焦的终端记录（F-503：paneKey = 最近一条 'launched' 的终端 id，缺了就不许摆空钮）。 */
export function cardTerminal(card: { paneKey?: unknown }): boolean {
  return typeof card.paneKey === 'string' && card.paneKey !== ''
}
