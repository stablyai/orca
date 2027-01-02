/**
 * F-726 第 5 轮 §2.2：board.tsx 的 0-indent「分色族」整族逐字搬进这里（逐字证明见
 * board-status-styles.test.ts 的 sha256 断言）。
 *
 * 六个成员都是「状态 → class 名」的纯映射，搬过来缩进层级没变，函数体连 doc 注释一个字节都没改，
 * 只在声明前加 export——board.tsx 六个成员全部要消费，所以导出面没有私留。
 *
 * 为什么值得单独一模块：这是整块板面**唯一的配色口径**，卡片底色 / 状态点 / 状态 pill / 抽屉 pill /
 * 洞察带的底座证据档位五处共用（见 D47 与 F-706 的取舍注释）。留在 board.tsx 里，它和 2200 行
 * mount 闭包混在一处，改一个类的名字要在全文件里数引用；搬出来后这条口径只剩一份、可以直接读。
 *
 * FAIL_CLASS_META_BY_NAME / FailureBucket 没跟着搬：它们服务 failed 原因的分组文案，消费点是
 * mountBoard 闭包里的洞察带注入，属于 E 族的口径而不是配色映射。
 *
 * 本模块零 import：分色只看传进来的 status / tone / tier 字符串，不碰桥、不碰 DOM、不持状态（F-718）。
 */
/**
 * failed 的分色轴（D47，显示层第一处「按原因分色」）。状态列只有一个 `failed`，把它一律画红，
 * 审核人就会以为系统坏了 46 次——而真机里这一半是人做的决定（验收驳回 / 派发前驳回 / 人工取消），
 * 根本没有故障。取舍：**红色只留给真故障**，能证明是人工判定的才退出红色转琥珀（#f59e0b，
 * 与 needs_you 的橙 #f97316 不同族，靠 lane + pill 文案区分）。
 * 读不出原因（老库 / 老快照 / transition 没有 reason）时**继续给红**：未知按「待查」处理比按
 * 「没问题」安全，兜底桶另有「原因未登记」徽标明说，不会静默并进哪一侧。
 * tone 统一由 board-projection 的 taskFailureView 给，卡片底色 / 状态点 / pill 三处共用，别各判各的。
 */
export type FailTone = 'human' | 'system'

export function failToneOf(failure: { tone?: string } | null | undefined): FailTone {
  return failure?.tone === 'human' ? 'human' : 'system'
}

/** 状态 → 状态 pill 配色类（needs_you 橙 / running 黄 / review·done emerald / failed 红，人工判定转琥珀）。 */
export function pillClass(status: string, failTone: FailTone = 'system'): string {
  switch (status) {
    case 'pending_approval':
    case 'paused':
      return 'p-attention'
    case 'running':
      return 'p-working'
    case 'wait_review':
      return 'p-review'
    case 'done':
      return 'p-done'
    case 'failed':
      return failTone === 'human' ? 'p-fail-human' : 'p-failed'
    default:
      return 'p-queued'
  }
}

/** 状态 → 卡片右上状态点配色类。 */
export function dotClass(status: string, failTone: FailTone = 'system'): string {
  switch (status) {
    case 'pending_approval':
    case 'paused':
      return 'd-attention'
    case 'running':
      return 'd-working'
    case 'wait_review':
      return 'd-review'
    case 'done':
      return 'd-done'
    case 'failed':
      return failTone === 'human' ? 'd-fail-human' : 'd-failed'
    default:
      return 'd-queued'
  }
}

/** 状态 → 卡片底色 tint 类（failed 留在 done lane，颜色按 D47 的原因分类走）。 */
export function tintClass(status: string, failTone: FailTone = 'system'): string {
  switch (status) {
    case 'pending_approval':
    case 'paused':
      return 't-attention'
    case 'running':
      return 't-working'
    case 'wait_review':
      return 't-review'
    case 'done':
      return 't-done'
    case 'failed':
      return failTone === 'human' ? 't-fail-human' : 't-failed'
    default:
      return ''
  }
}

/**
 * 底座证据三档 → pill 配色（F-706）。刻意**不给「不可用」留色**：未验证走排队态的中性灰，
 * 成功走 done，失败走 failed 的分色轴（tone 由 taskFailureView 给，与卡片同一判据）。
 * 于是「琥珀 / 红」在整块板面上始终只代表「某一次任务的结局」，不代表底座判词。
 */
export function kindTierPillClass(row: {
  tier: string
  tone?: string
}): 'p-queued' | 'p-done' | 'p-failed' | 'p-fail-human' {
  if (row.tier === 'recent_success') {return 'p-done'}
  if (row.tier === 'recent_failure') {return pillClass('failed', failToneOf({ tone: row.tone }))}
  return 'p-queued'
}
