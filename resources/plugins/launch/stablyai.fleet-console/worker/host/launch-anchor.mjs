/**
 * F-727 第 2 轮：「时间线里最后一条 launched」这一锚点形状的单点。
 *
 * 本单动机：这个形状此前在 8 家各自倒扫一遍（main / scheduler / runner / observer）。锚点以后
 * 换兜底字段或加 verdict 就要 8 处同改，漏一家就重演第 1 轮「两家写侧只改了一家」。收敛到这里
 * 之后，形状只有一处。
 *
 * 这里**不做任何 payload 解释**——各调用点的取值口径各不相同（事件对象 / 下标 / payload ?? {} /
 * 命中即取三键 / 命中即取 paneKey），一律留在调用方，本模块只负责「找哪一条」。
 *
 * ⚠️ 「本回合开启者」**不在**本模块：那是 D85 的口径（在 `observer/done-latch.mjs`，相对上一条
 * 不算新回合就继续往回退），它不是「最后一条 launched」。别把两者合并。
 */

/** 非数组（含 null / undefined）一律当空时间线。 */
function asList(events) {
  return Array.isArray(events) ? events : []
}

/**
 * 最后一条 `kind === 'launched'` 的下标。
 * @param {Array<{ kind?: string }>|null|undefined} events 旧→新
 * @returns {number} 命中下标；无 launched / 非数组 / null → -1
 */
export function lastLaunchedIndex(events) {
  const list = asList(events)
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (list[i]?.kind === 'launched') {return i}
  }
  return -1
}

/**
 * 最后一条 launched 的事件本体（原对象，不复制、不改写）。
 * @param {Array<{ kind?: string }>|null|undefined} events 旧→新
 * @returns {object|null} 无 launched → null
 */
export function lastLaunchedEvent(events) {
  const index = lastLaunchedIndex(events)
  return index < 0 ? null : (asList(events)[index] ?? null)
}
