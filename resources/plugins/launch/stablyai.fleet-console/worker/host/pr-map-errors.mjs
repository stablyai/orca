/**
 * F-738：PR 映射的**拒绝面**单点——reason 的人话文案表、形状类 reason 的闭集、字段名到文案的映射，
 * 以及 `PrMapValidationError`。从 worker/host/pr-map.mjs 整体搬来（不是复制，pr-map.mjs 里不留第二份），
 * 并由它原样再导出这四个名字，所以现读的调用方一行引用都不用改。
 *
 * 拆得开的判据：校验规则跟着**字段**走（留在 pr-map.mjs 的 FIELD_SPECS 里），而错误对象与文案只跟着
 * **reason** 走——这一层没有 store、没有 kv、没有 git，纯词汇表。
 * 消息面按「字段名 + 枚举 reason + 长度」固定拼装，绝不含输入原文（注入面的纪律见 pr-map.mjs 文件头）。
 *
 * F-740 §2.1：本文件过去反向 import pr-map.mjs 拿两份键清单与默认面名，于是这两个文件之间有一条环。
 * 清单与面名现在住在纯常量叶子 pr-map-keys.mjs（它谁都不 import 之外的 pr-map 侧模块），依赖方向从此
 * 只剩一个：`pr-map.mjs → pr-map-keys.mjs ← pr-map-errors.mjs`。
 */

import {
  PR_MAP_DELETE_KEYS,
  PR_MAP_DELETE_REQUEST,
  PR_MAP_SET_KEYS,
  PR_MAP_SET_REQUEST
} from './pr-map-keys.mjs'

/** 字段名 → 错误消息里的人话说明（固定文案，不掺输入）。 */
export const FIELD_LABELS = Object.freeze({
  projectId: 'projectId（项目键）',
  upstream: 'upstream（上游 owner/repo）',
  fork: 'fork（fork owner/repo）',
  base: 'base（基线分支）',
  payload: '入参'
})

/** 形状类 reason（错误文案要说「要求 owner/repo、无元字符」）；其余 reason 各有一句自己的说明。 */
export const SHAPE_REASONS = new Set([
  'missing',
  'empty',
  'too_long',
  'has_whitespace',
  'shell_meta',
  'dot_dot',
  'not_owner_repo',
  'bad_key_shape',
  'bad_ref'
])

/** 非形状类 reason 的固定文案（同样不含任何输入内容）。 */
export const REASON_TEXTS = Object.freeze({
  /**
   * 两份键清单**拼自** `PR_MAP_SET_KEYS` / `PR_MAP_DELETE_KEYS`（F-738 §2.3）：清单的唯一定义点是
   * pr-map-keys.mjs 里那张字段名顺序表与那份注销面单键表，这里手抄就是埋第二份会漂的事实——加一个
   * 合法键，旧文案会红（faces 里那条派生断言拦着）。仍写成 getter 而不是顶层求值：文案每次现拼，
   * 不在模块加载时就焊成一份字符串常量（断环之前的 TDZ 理由已随 F-740 §2.1 消失，留着的是这条）。
   */
  get bad_payload() {
    return (
      `入参必须是对象（写入口 { ${PR_MAP_SET_KEYS.join(', ')} }，` +
      `注销面 { ${PR_MAP_DELETE_KEYS.join(', ')} }）`
    )
  },
  unknown_keys: '入参含本面未定义的键，本次未执行任何操作（只点名键名，不回显值）',
  kv_unavailable:
    'store 的 KV 通道不可用或读失败（内存兜底 store / kv 表缺失），映射无处落，本次未写入',
  too_many_entries: '运行期映射条目数已达上限，本次未写入'
})

/** `face` 的合法闭集（F-740 §2.2 的构造闸）：只有这两个请求面会抛本类。集合从叶子模块的两个面名常量
 *  派生，不手抄面名——加第三个面时这里跟着清单变，构造闸不会漂成「认得旧面、放行新面」。 */
const VALID_FACES = Object.freeze(new Set([PR_MAP_SET_REQUEST, PR_MAP_DELETE_REQUEST]))

/** 校验不过时抛的错误（消息按字段+reason 固定拼装，绝不含输入原文）。 */
export class PrMapValidationError extends Error {
  /**
   * @param {string} field @param {string} reason @param {number} [length]
   * @param {{ note?: string, face: string }} [options] `face` 是请求面名，**必填**（F-740 §2.2）：
   *   既拼进消息前缀，也挂到实例上供审计落库（F-738 §2.2，两面从此在 `fleet.db` 里分得开）。
   *   这里曾有过一个 `face = PR_MAP_SET_REQUEST` 的默认值，于是「注销面新加一条忘记传 face 的拒绝」
   *   会被静默记成 `fleet.setPrMap`——`main.mjs` 两处 catch 写的是 `cause.face ?? null`，那个 `?? null`
   *   把漏传洗成合法的 null，审计里永远看不见。现在漏传/传错面名当场 TypeError，宁可炸也不静默落库。
   *   `note` 只允许放**枚举与计数**这类安全线索（例如超限时的可注销条数），绝不塞输入内容——而且它
   *   **只进消息、不进审计**：未知键的 note 里点名的键名是调用方自己写的，审计表要长期留存并全文检索，
   *   那种字符串不该落库。
   */
  constructor(field, reason, length = 0, { note = '', face } = {}) {
    if (!VALID_FACES.has(face)) {
      throw new TypeError(
        `PrMapValidationError: face 必填，且只能是 ${[...VALID_FACES].join(' / ')} 之一（漏传或传错面名会把审计记到另一个面上）`
      )
    }
    const head = SHAPE_REASONS.has(reason)
      ? `${FIELD_LABELS[field] ?? '入参'} 形状不合格（${reason}${length > 0 ? `，长度 ${length}` : ''}）` +
        `——要求 owner/repo 形态、无空白与控制/Shell 元字符、无 ".."，这些值会变成 git 命令行的位置参数。` +
        `输入内容不回显。`
      : `${REASON_TEXTS[reason] ?? '映射写入被拒'}（${reason}）${note === '' ? '' : `——${note}`}`
    super(`${face}: ${head}`)
    this.name = 'PrMapValidationError'
    this.field = field
    this.reason = reason
    this.length = length
    this.face = face
  }
}
