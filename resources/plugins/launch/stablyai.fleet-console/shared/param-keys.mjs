/**
 * F-744 §2.1：「未知入参键」执法器的 shared 叶子（零相对 import，谁都能取用而不引回边）。
 *
 * 口径与 worker/host/task-actions.mjs、worker/surface/recycle.mjs 同族：收集式（一次报全部未知键、
 * 去重、字典序），抛 `new Error`。**只点名键名，绝不回显值**（D49：未知键里装的可能是凭据），
 * 也不 JSON.stringify(params)——那等于把值写进日志。存量三套实现本单不搬、不并（收敛方向未定）。
 */

/** 零入参面的允许清单：传它 = 「这个面不接受任何入参键」。 */
export const NO_PARAM_KEYS = Object.freeze([])

/**
 * F-751 §2.1：五个「真的读 input」的面的允许清单。键名与顺序 = `worker/main.mjs` 各 handler 体里
 * `params.<k>` 的出现顺序；一致性由 `worker/observer/main-param-closure.test.mjs` 现读源码钉住
 * （清单只有一个定义点，见 F-742 的「收尾常量只有一个定义点」）。
 */
export const COMMAND_PARAM_KEYS = Object.freeze(['command', 'args'])
export const DIFF_PARAM_KEYS = Object.freeze(['taskId', 'page'])
export const WHY_PARAM_KEYS = Object.freeze(['taskId', 'runId'])
export const METRIC_PARAM_KEYS = Object.freeze(['name', 'ms'])
export const TOKEN_PARAM_KEYS = Object.freeze(['token'])

// `allowed` 只收数组或空：字符串会让 `known.includes` 退化成子串匹配，
// `allowed='taskId'` 就把 task/Id/d 全当合法键。非数组当场抛，别留静默放行。
function asAllowed(allowed) {
  if (allowed === undefined || allowed === null) {return NO_PARAM_KEYS}
  if (!Array.isArray(allowed))
    {throw new TypeError(`param-keys: allowed 须是数组，收到 ${typeof allowed}`)}
  return allowed
}

/**
 * 纯收集器：返回 params 里不在 allowed 中的键名（去重 + 字典序，与书写顺序无关）。
 * 非对象载荷（含 undefined / null / 字符串 / 数字）一律 []（存量 55 处这么调）；`allowed` 非数组则抛。
 * @param {unknown} params
 * @param {readonly string[]} [allowed]
 * @returns {string[]}
 */
export function unknownParamKeys(params, allowed) {
  const known = asAllowed(allowed)
  if (params === null || typeof params !== 'object') {return []}
  return [...new Set(Object.keys(params).filter((key) => !known.includes(key)))].sort()
}

/**
 * 断言器：有未知键即抛，没有则静默返回。面名可传 `REQUESTS.x` 的值（已带 `fleet.` 前缀）
 * 或裸名（`snapshot`），文案里一律念成 `fleet.snapshot`。
 * @param {{ face: string, params: unknown, allowed?: readonly string[] }} options
 */
export function assertParamKeys({ face, params, allowed }) {
  const list = asAllowed(allowed)
  const unknown = unknownParamKeys(params, list)
  if (unknown.length === 0) {return}
  const named = face.startsWith('fleet.') ? face : `fleet.${face}`
  const keys = unknown.map((key) => `"${key}"`).join('、')
  const accepts =
    list.length === 0
      ? `${named} 不接受任何入参键，未执行任何操作`
      : `${named} 只接受 ${list.join('|')}，未执行任何操作`
  throw new Error(`${named}: 未知入参 ${keys}——${accepts}`)
}
