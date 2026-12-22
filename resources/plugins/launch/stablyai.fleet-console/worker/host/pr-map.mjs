/**
 * D45：fork+PR 项目映射的运行期配置面（形状校验 + KV 存储 + 生效视图）。
 *
 * 此前映射只有 `task-actions.mjs` 里那份编译期字面量 ⇒ 除 deeptutor 外任何项目 approve 都只会
 * `pr.skipped`，F-403 的「推 fork + 开 PR」在真机上永远走不到。本模块把那份字面量降级成**兜底默认**
 * （逐字不变），真实生效映射 = 运行期覆盖 ∪ 默认。
 *
 * # 存储选型：store 的 KV 单键（`pr_project_map`），不是 `projects` 表列
 * - store 的 schema 里**没有 projects 表**（项目集合来自宿主 `workspace.list` 快照，插件不持久化），
 *   加列要先加表和迁移，为一份 <64 条的配置改 schema 不划算；
 * - 映射整体读、整体写（approve 一次读一遍），单键 = 一次 `kvGet`；按 projectId 拆多键则需要前缀扫描，
 *   而 kv 契约只有 get/set（没有 list），拆键等于自己再维护一份索引；
 * - 映射（upstream/fork/base）**不是凭据**，落 SQLite 与日志都允许，且单键 JSON 本身就是人工可读的
 *   导出面（`sqlite3 fleet.db "select value from kv where key='pr_project_map'"`）；
 * - 读失败（旧库无 kv 表 / 值被手改坏）一律按「没有运行期覆盖」处理并如实回报 `kvError`，
 *   绝不让 approve 因为配置面读坏而失败。
 *
 * # argv 注入面（这条是安全边界，不是风格问题）
 * 映射值最终会变成 `git -C <wt> … push https://github.com/<fork>.git refs/heads/…` 的**位置参数**，
 * 以及 `POST /repos/<upstream>/pulls` 的 URL 段与 `base` 字段。所以写入口按闭集白名单校验：
 * - 首字符必须字母/数字（堵掉 `-…` 被 git 当选项解析这条路），其后只允许 `[A-Za-z0-9._/-]`；
 *   空白、控制字符、shell 元字符（`; & | \` $ ( ) { } [ ] < > ! * ? ~ # ' " \\ ^ %`）一律拒；
 * - `..`、`//`、结尾 `/` `.` `-`、`.lock` 结尾、`@{` 这些 git ref / repo 规则里的坑单独点名；
 * - 长度分别封顶（键 128、repo 120、base 100），条目数封顶 64。
 * 错误消息与审计只出现**字段名 + 枚举 reason + 长度**，绝不回显输入原文（可疑输入本身可能就是凭据
 * 或注入串）。读取侧同样重新校验一遍：KV 里的值可能被人工 `sqlite3` 改过，那就不再是「已过校验」的
 * 数据——坏条目丢弃而不是放行。
 *
 * # D59 注销面：为什么是 tombstone 而不是物理删
 * 生效映射 = 运行期覆盖 ∪ 源码默认。物理删只清得掉运行期那一层，`deeptutor` 这类**源码默认键**会立刻
 * 重新透出（它本来就不在 KV 里），于是「删除」反而恢复了越权映射。所以注销命中默认键时写一个标记条目
 * `{ source: 'tombstone' }`，让 defaults 合并、`list()`、`resolve()` 三处都跳过它；`resolve()` 命中
 * 标记必须返回「无映射」，approve 才会落回既有的 `pr.skipped`（不 push、不开 PR）。
 * 只有「该键压根不在默认项里」时才物理删——那时没有第二层要遮蔽，顺带把 64 名额还回来。
 *
 * # D68：可逆性挂在**写入口**，不在注销面
 * 上面那条 tombstone 规则留下一个副作用：`deeptutor` 本来是 `source:default`，注销一次再按原值写回，
 * KV 里就永久多出一条内容相同的运行期条目（`source:runtime`、`overridden:true`）。值没变、
 * `resolve()` 也没变，所以这不是越权通道；坏的是**可观测性**——「这条映射到底谁提供的」被一次试探性
 * 注销永久改写，`overridden` 从此不再等于「有人特意覆盖过」。
 * 修法不能放在 `remove()` 里：注销时物理删一个「内容与默认项等价」的 KV 条目 = 默认项立刻重新透出
 * = 这次注销等于没做，正是 D59 要堵的那条越权路（「先写成等价再注销」也就成了绕过 tombstone 的通道）。
 * 所以判据只在写入口生效，方向是单向的：**内容等价的覆盖 = 没有覆盖意图**。写入口拿到的条目若与该键
 * 命中的源码默认项逐字等价，就把这个键从 KV 里整个去掉（顺带抹掉同键的注销标记），退回
 * 「KV 里压根没有此键」= 回到 default 层。等价判据要求三段全同且都过了同一套归一，任一段不同就是真覆盖，
 * 照旧落 runtime；键不在默认项里时更没有可退回的层，也照旧落 runtime。
 */

// F-740 §2.1：两份入参键清单与两个请求面名住进纯常量叶子 pr-map-keys.mjs，方向变成单向的
// `pr-map.mjs → pr-map-keys.mjs ← pr-map-errors.mjs`，F-738 搬薄拒绝面留下的那条模块环从此没有。
// 这里既 import 自己三个函数体要用到的，也原样再导出——现读的调用方一行引用都不改。
import {
  PR_MAP_DELETE_KEYS,
  PR_MAP_DELETE_REQUEST,
  PR_MAP_SET_KEYS,
  PR_MAP_SET_REQUEST
} from './pr-map-keys.mjs'
export {
  PR_MAP_DELETE_KEYS,
  PR_MAP_DELETE_REQUEST,
  PR_MAP_SET_KEYS,
  PR_MAP_SET_REQUEST
} from './pr-map-keys.mjs'

// F-738：拒绝面（reason 文案表、形状 reason 闭集、字段人话名、错误类）的单点在 pr-map-errors.mjs。
// 这里 import 要抛的那个类，并把四个名字原样再导出——现读的调用方一行引用都不改。
import { PrMapValidationError } from './pr-map-errors.mjs'
export {
  FIELD_LABELS,
  PrMapValidationError,
  REASON_TEXTS,
  SHAPE_REASONS
} from './pr-map-errors.mjs'

/** KV 单键（`store.kvSet/kvGet`）。 */
export const PR_MAP_KV_KEY = 'pr_project_map'
/** 注销标记的 `source` 值：KV 里那条变成 `{ source: 'tombstone' }`（不带 upstream/fork/base）。 */
const PR_MAP_TOMBSTONE_SOURCE = 'tombstone'
/** 项目键长度上限（宿主 projectId 是 UUID，36 字符；留足人类可读名的余量）。 */
export const PR_MAP_KEY_MAX = 128
/** `owner/repo` 总长上限。 */
export const PR_MAP_REPO_MAX = 120
/** base 分支名长度上限。 */
export const PR_MAP_BASE_MAX = 100
/** 运行期条目上限（挡手滑写入的巨大映射）。 */
export const PR_MAP_ENTRY_MAX = 64

/**
 * 源码兜底默认映射（PRD WP3.4 的 DeepTutor 管道，2026-12）。
 * D45 之后它只是**兜底**：运行期同键覆盖、新键追加。生效映射请用 `createPrMapStore().list()`
 * 或请求面 `fleet.prMap`，不要直接拿这份字面量当全部。
 */
export const PR_PROJECT_MAP = Object.freeze({
  deeptutor: Object.freeze({ upstream: 'HKUDS/DeepTutor', fork: 'wmym/DeepTutor', base: 'dev' })
})

/** 拒绝原因闭集（进审计与错误消息，永远不含输入内容）。 */
export const PR_MAP_REJECT_REASONS = Object.freeze([
  'missing',
  'empty',
  'too_long',
  'has_whitespace',
  'shell_meta',
  'dot_dot',
  'bad_key_shape',
  'not_owner_repo',
  'bad_ref',
  'bad_payload',
  'unknown_keys',
  'too_many_entries',
  'kv_unavailable'
])

/** 首尾空白 trim 后仍残留的空白/控制字符——出现即拒。 */
const WHITESPACE_OR_CONTROL_RE = /[\s\x00-\x1f\x7f]/
/** shell / 命令行元字符白名单之外的字符（这些会进 git argv 与 URL 段）。 */
const SHELL_META_RE = /[;&|`$()[\]<>!*?~#'"\\^%{}]/
/** 项目键：首字符字母数字，其后允许 `.` `-` `_`（UUID 与仓库目录名都在这里）。 */
const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
/** repo 段：同上，且不以 `.` `-` 结尾（GitHub 仓库名的实际约束）。 */
const REPO_SEGMENT_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/
/** 分支段：允许 `/`（release/1.0 这类带斜杠的分支名），首字符仍须字母数字。 */
const REF_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/

/** 三段公共形状预检（类型/空/长度/空白/元字符）。 */
function checkCommon(value, max) {
  if (typeof value !== 'string') {return { ok: false, reason: 'missing', length: 0 }}
  const trimmed = value.trim()
  // 长度是唯一安全的线索：形状被拒时审计要能说出「多长」，又绝不带上内容本身。
  if (trimmed === '') {return { ok: false, reason: 'empty', length: 0 }}
  if (trimmed.length > max) {return { ok: false, reason: 'too_long', length: trimmed.length }}
  if (WHITESPACE_OR_CONTROL_RE.test(trimmed)) {
    return { ok: false, reason: 'has_whitespace', length: trimmed.length }
  }
  if (SHELL_META_RE.test(trimmed))
    {return { ok: false, reason: 'shell_meta', length: trimmed.length }}
  return { ok: true, value: trimmed }
}

/** `owner/repo` 形状：恰好一段 `/`，两段各自过 REPO_SEGMENT_RE，段内无 `..`。 */
function checkRepo(value) {
  if (value.includes('..')) {return { ok: false, reason: 'dot_dot' }}
  const segments = value.split('/')
  if (segments.length !== 2) {return { ok: false, reason: 'not_owner_repo' }}
  for (const segment of segments) {
    if (segment.length === 0 || segment.length > 100) {return { ok: false, reason: 'not_owner_repo' }}
    if (!REPO_SEGMENT_RE.test(segment)) {return { ok: false, reason: 'not_owner_repo' }}
  }
  return { ok: true }
}

/** git 分支名规则（check-ref-format 的插件侧子集）：无 `..` `//`、不以 `/` 或 `.lock` 结尾、无 `@{`。 */
function checkRef(value) {
  if (value.includes('..')) {return { ok: false, reason: 'dot_dot' }}
  if (value.includes('@{')) {return { ok: false, reason: 'bad_ref' }}
  if (value.endsWith('/') || value.endsWith('.lock') || value.includes('//')) {
    return { ok: false, reason: 'bad_ref' }
  }
  if (!REF_RE.test(value)) {return { ok: false, reason: 'bad_ref' }}
  return { ok: true }
}

/** 项目键深检（`validatePrMapInput` 与 D59 的注销面共用这一条规则，不再另开一套）。 */
function checkKey(value) {
  if (value.includes('..')) {return { ok: false, reason: 'dot_dot' }}
  return KEY_RE.test(value) ? { ok: true } : { ok: false, reason: 'bad_key_shape' }
}

/**
 * 只校验项目键：注销面的入参就是一个键，形状规则必须和写入口那条完全一致
 * （同一处 trim、同一处小写归一、同一个 KEY_RE，否则会出现「删得掉但写不进」的键）。
 * @param {unknown} value
 * @returns {{ ok: true, projectId: string }
 *   | { ok: false, field: 'projectId', reason: string, length: number }}
 */
export function validatePrMapKey(value) {
  const common = checkCommon(value, PR_MAP_KEY_MAX)
  if (!common.ok) {
    return { ok: false, field: 'projectId', reason: common.reason, length: common.length ?? 0 }
  }
  const projectId = common.value.toLowerCase()
  const verdict = checkKey(projectId)
  if (!verdict.ok)
    {return { ok: false, field: 'projectId', reason: verdict.reason, length: projectId.length }}
  return { ok: true, projectId }
}

/** 每个字段的「限额 + 校验器」。字段名在这里只作为查表的键出现，**清单本身不在本文件**——
 *  唯一清单是 pr-map-keys.mjs 的 `PR_MAP_SET_KEYS`（F-740 §2.1 断环把它搬进叶子，F-738 §2.3 的
 *  「只派生、不手抄」跟着一起搬）。漏配一个字段名 → 下面那次展开当场 TypeError，不会静默放宽。 */
const FIELD_RULES = Object.freeze({
  projectId: [PR_MAP_KEY_MAX, checkKey],
  upstream: [PR_MAP_REPO_MAX, checkRepo],
  fork: [PR_MAP_REPO_MAX, checkRepo],
  base: [PR_MAP_BASE_MAX, checkRef]
})
/** 写入口的逐键规格表（顺序 = 缺键时先报谁），成员与顺序**全部取自 `PR_MAP_SET_KEYS`** ⇒ 键集派生自
 *  那份清单，不再有第二份清单，「校验查四个、闸放五个」那种漂移在本文件里写不出来。两份清单同时喂给
 *  pr-map-errors.mjs 的 `bad_payload` 文案（F-738 §2.3：那边也只派生，不手抄）。 */
const FIELD_SPECS = Object.freeze(PR_MAP_SET_KEYS.map((field) => [field, ...FIELD_RULES[field]]))

/**
 * 写入口入参的闭集校验：`PR_MAP_SET_KEYS` 里的字段逐个过（缺键先报，早于未知键那道闸）。
 * 返回值与抛错都只有**字段名 + reason + 长度**，永不含内容。
 * @param {unknown} input
 * @returns {{ ok: true, entry: { projectId: string, upstream: string, fork: string, base: string } }
 *   | { ok: false, field: string, reason: string, length: number }}
 */
export function validatePrMapInput(input) {
  const params = typeof input === 'object' && input !== null && !Array.isArray(input) ? input : null
  if (params === null) {return { ok: false, field: 'payload', reason: 'bad_payload', length: 0 }}
  /** @type {Record<string, string>} */
  const entry = {}
  for (const [field, max, deep] of FIELD_SPECS) {
    const common = checkCommon(/** @type {any} */ (params)?.[field], max)
    if (!common.ok) {
      return { ok: false, field, reason: common.reason, length: common.length ?? 0 }
    }
    const value = field === 'projectId' ? common.value.toLowerCase() : common.value
    const verdict = deep(value)
    if (!verdict.ok) {
      return {
        ok: false,
        field,
        reason: verdict.reason,
        length: value.length
      }
    }
    entry[field] = value
  }
  return { ok: true, entry }
}

/** 未知入参键即拒（F-737，补 D49/D50/F-734 那条闭集纪律）：两面旧代码都只逐键读自己认识的，清单外的
 *  键看都不看——调用方以为自己开了 `force`/`cascade`，实际什么都没发生还拿到 ok:true。只点名键名
 *  （去重、字典序，与书写顺序无关）与本面允许清单；值一概不回显，未知键里装的可能是凭据。 */
function assertPrMapKeys(params, allowed, face) {
  const unknown = [...new Set(Object.keys(params).filter((key) => !allowed.includes(key)))].sort()
  if (unknown.length === 0) {return}
  const note = `未知键 ${unknown.map((key) => `"${key}"`).join('、')}——只接受 ${allowed.join(' | ')}`
  throw new PrMapValidationError('payload', 'unknown_keys', unknown.length, { face, note })
}

/** KV 里的一条注销标记（D59）：值只有 source，不带映射内容——被删的那份不该继续留在库里。 */
const TOMBSTONE_ENTRY = Object.freeze({ source: PR_MAP_TOMBSTONE_SOURCE })

/**
 * 这条 KV 值是注销标记吗？判定**只看 `source`**，即使有人手改出一个「既标 tombstone 又留着
 * upstream」的混合条目也按注销处理——两个方向里宁可少推一次，也不多推一次。
 * @param {unknown} value
 */
function isTombstone(value) {
  return (
    typeof value === 'object' &&
    value !== null &&
    /** @type {any} */ (value).source === PR_MAP_TOMBSTONE_SOURCE
  )
}

/** 生效条目数（tombstone 不是映射，不占 64 名额，理由见 `remove` 上方的取舍注释）。 */
function countLive(map) {
  let live = 0
  for (const value of Object.values(map)) {if (!isTombstone(value)) live += 1}
  return live
}

/** KV 里的一条（或默认映射里的一条）→ 归一并复检；不合格返回 null（读侧的兜底，见文件头）。 */
function sanitizeEntry(raw) {
  const verdict = validatePrMapInput(raw)
  return verdict.ok ? verdict.entry : null
}

/**
 * D68 判据：这条**已过校验**的运行期条目是否与它命中的源码默认项逐字等价（等价 = 没有覆盖意图）。
 * 两侧都过了同一套归一（默认项进 `base` 时走 `sanitizeRuntimeMap`，入参走 `validatePrMapInput`），
 * 所以这里只做三段字面比较，不再 trim / 不再小写归一——否则会出现「判据比生效值宽松」的漂移。
 * 键不在默认项里一律 false：没有可退回的那一层，条目必须留在 KV，否则映射直接消失。
 * @param {Record<string, { upstream: string, fork: string, base: string }>} base
 * @param {{ projectId: string, upstream: string, fork: string, base: string }} entry
 */
function isVerbatimDefault(base, entry) {
  const fallback = base[entry.projectId]
  if (!fallback) {
    return false
  }
  return (
    entry.upstream === fallback.upstream &&
    entry.fork === fallback.fork &&
    entry.base === fallback.base
  )
}

/** 从 KV 原始值取出干净的映射对象（非对象 / 坏条目 → 丢弃，不抛）；注销标记原样保留为标记。 */
function sanitizeRuntimeMap(raw) {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {return {}}
  /** @type {Record<string, { upstream: string, fork: string, base: string } | { source: string }>} */
  const out = {}
  for (const [key, value] of Object.entries(raw)) {
    if (isTombstone(value)) {
      // 标记也过一遍键规则：键形状不合格（手改的垃圾）整个丢掉，不给它遮蔽默认项的机会。
      const verdict = validatePrMapKey(key)
      if (verdict.ok) {out[verdict.projectId] = TOMBSTONE_ENTRY}
      continue
    }
    const entry = sanitizeEntry({
      projectId: key,
      upstream: value?.upstream,
      fork: value?.fork,
      base: value?.base
    })
    if (entry !== null)
      {out[entry.projectId] = { upstream: entry.upstream, fork: entry.fork, base: entry.base }}
  }
  return out
}

/**
 * 创建映射存储。生产不注入也能跑（kv 走 store 契约扩展）。
 * @param {{ store?: { kvGet?: (key: string) => Promise<unknown>, kvSet?: (key: string, value: unknown) => Promise<void> },
 *   defaults?: Record<string, { upstream: string, fork: string, base: string }>,
 *   kvKey?: string, maxEntries?: number }} [options]
 */
export function createPrMapStore({
  store = null,
  defaults = PR_PROJECT_MAP,
  kvKey = PR_MAP_KV_KEY,
  maxEntries = PR_MAP_ENTRY_MAX
} = {}) {
  const base = sanitizeRuntimeMap(defaults)
  const canPersist = typeof store?.kvGet === 'function' && typeof store?.kvSet === 'function'

  /** 运行期映射；`{}` = 没有覆盖，`kvError` = 想读但读坏了（两者对审核人是两件事）。 */
  const runtime = async () => {
    if (!canPersist) {return { map: {}, kvError: false, persisted: false }}
    try {
      return { map: sanitizeRuntimeMap(await store.kvGet(kvKey)), kvError: false, persisted: true }
    } catch {
      return { map: {}, kvError: true, persisted: false }
    }
  }

  /**
   * 生效视图（人工可读的导出面）：每条带 `source: 'runtime'|'default'`。
   * 同键的运行期条目把默认条目顶掉（不会出现两条同键）。
   * D59：被注销的键**一条都不透出**（连 upstream/fork/base 都不给），只在 `tombstoneCount` 里计数——
   * 否则操作人看到空视图会以为「映射本来就没有」，看不出这里刚关掉一条越权通道。
   */
  const list = async () => {
    const { map, kvError, persisted } = await runtime()
    const entries = []
    let tombstoneCount = 0
    for (const [key, value] of Object.entries(base)) {
      const override = map[key]
      if (isTombstone(override)) {
        tombstoneCount += 1 // 跳过点一：defaults 合并——注销过的默认项不再透出。
        continue
      }
      entries.push({
        projectId: key,
        ...(override ?? value),
        source: override ? 'runtime' : 'default',
        overridden: Boolean(override)
      })
    }
    for (const [key, value] of Object.entries(map)) {
      if (base[key]) {continue}
      if (isTombstone(value)) {
        tombstoneCount += 1 // 跳过点二：运行期那层的注销标记同样不进 entries。
        continue
      }
      entries.push({ projectId: key, ...value, source: 'runtime', overridden: false })
    }
    entries.sort((a, b) => a.projectId.localeCompare(b.projectId))
    return {
      entries,
      runtimeCount: countLive(map),
      tombstoneCount,
      defaultCount: Object.keys(base).length,
      kvKey,
      kvUsable: canPersist,
      kvReadError: kvError,
      // 内存兜底 store 没有 kv 方法：写入口会明确拒绝，视图这里也如实说清。
      kvPersisted: persisted,
      maxEntries
    }
  }

  /**
   * 按候选键（调用方给优先级，通常是 projectId → 快照项目名）解析生效映射。
   * `kvError` 为真表示「运行期那层想读但读坏了」——调用方要如实说出来，否则审核人会以为
   * 自己配过的映射不存在（读失败与没配过在持久面上是两件事）。
   * D59 跳过点三：命中注销标记 = **无映射**（不回落 `base[key]`），调用方据此走 `pr.skipped`。
   * 只跳过这一个键，其余候选键继续试（注销「这个项目」不该顺手关掉别的项目的映射）。
   * @param {string[]} keys
   * @returns {Promise<{ entry: { projectId: string, upstream: string, fork: string, base: string }|null,
   *   source: 'runtime'|'default'|null, kvError: boolean }>}
   */
  const resolve = async (keys) => {
    const candidates = Array.isArray(keys) ? keys : [keys]
    const { map, kvError } = await runtime()
    for (const key of candidates) {
      if (typeof key !== 'string' || key === '') {continue}
      const override = map[key]
      if (isTombstone(override)) {continue}
      const hit = override ?? base[key]
      if (hit) {
        return {
          entry: { projectId: key, ...hit },
          source: override ? 'runtime' : 'default',
          kvError
        }
      }
    }
    return { entry: null, source: null, kvError }
  }

  /**
   * 写入口（纯配置面，**不**触发任何 push/PR——PR 只在 approve 的伴生动作里发生）。
   * 同键的注销标记会被这次写入直接撤销（改指 = 重新启用）。
   * D68：写回的三段与源码默认项逐字等价时，这个键从 KV 里**整个去掉**（等价 = 没有覆盖意图），
   * 于是 `source` 如实回到 `'default'`——注销过一次不再是不可逆的。不等价（任一段不同）才是真覆盖，
   * 照旧落 `'runtime'`；键压根不在默认项里时也照旧落 `'runtime'`（没有可退回的层）。
   * 等价条目因此不占 64 名额：它不是一条覆盖，退回去的透出值来自源码默认，删它不改变 `resolve()`。
   * @param {unknown} input 见 `PR_MAP_SET_KEYS`（清单外的键当场拒，见 `assertPrMapKeys`）
   * @returns {Promise<{ entry: object, entryCount: number, source: 'runtime'|'default' }>}
   */
  const upsert = async (input) => {
    const verdict = validatePrMapInput(input)
    if (!verdict.ok)
      {throw new PrMapValidationError(verdict.field, verdict.reason, verdict.length, {
        face: PR_MAP_SET_REQUEST
      })}
    assertPrMapKeys(input, PR_MAP_SET_KEYS, PR_MAP_SET_REQUEST)
    if (!canPersist) {
      throw new PrMapValidationError('payload', 'kv_unavailable', 0, { face: PR_MAP_SET_REQUEST })
    }
    const { map, kvError } = await runtime()
    if (kvError)
      {throw new PrMapValidationError('payload', 'kv_unavailable', 0, { face: PR_MAP_SET_REQUEST })}
    const toDefault = isVerbatimDefault(base, verdict.entry)
    const next = { ...map }
    if (toDefault) {
      delete next[verdict.entry.projectId]
    } else {
      next[verdict.entry.projectId] = {
        upstream: verdict.entry.upstream,
        fork: verdict.entry.fork,
        base: verdict.entry.base
      }
    }
    const live = countLive(next)
    if (live > maxEntries) {
      // 死锁出口必须写在报错里：没有注销面时「写满」= 永久锁死映射面（D59 第 2 条缺陷）。
      // 可注销条数只给计数，不给任何一条的内容。
      const reclaimable = live - 1
      throw new PrMapValidationError('payload', 'too_many_entries', live, {
        face: PR_MAP_SET_REQUEST,
        note:
          `上限只数生效条目（注销标记不占名额）。可先用 ${PR_MAP_DELETE_REQUEST} 注销这 ` +
          `${reclaimable} 条里的至少 1 条腾出名额——注销只回键名，不回映射内容。`
      })
    }
    await store.kvSet(kvKey, next)
    const source = toDefault ? 'default' : 'runtime'
    return {
      entry: { ...verdict.entry, source },
      entryCount: live,
      source
    }
  }

  /**
   * 注销这条映射（D59）。为什么注销标记不占 `maxEntries` 名额——显式取舍（两害取其轻）：
   * - **计入配额**等于对做安全操作收费：写满 64 条后想腾位必须先注销，而注销本身又占一格，
   *   名额永远腾不出来——正是 D59 要修的「写满即永久锁死」，只是把死锁换了个方向。
   * - **不计入**的绕过空间被封在源头：标记只在「该键命中源码默认项」时才写（只有那时才有东西
   *   要遮蔽），纯运行期条目走物理删直接把格子还回去。所以标记总数 ≤ 源码默认键数（当前 1），
   *   不是调用方可以自助放大的面；被放弃的代价只是 KV 里多个几十字节的占位，不是多一条映射。
   * D68 明确**不**在这里做等价短路：即使 KV 里那条与默认项逐字等价，命中默认键也必须留标记。
   * 否则「注销」会把默认项原样放回来 = 这次操作什么都没关掉，而调用方只要「先写成等价再注销」
   * 就能让 tombstone 永不落地——遮蔽语义正是 D59 立起来的封锁面，不可逆性要由写入口去偿还（见 `upsert`）。
   * @param {unknown} input 见 `PR_MAP_DELETE_KEYS`（这个面只该有一个入参，多给的都是误解）
   * @returns {Promise<{ projectId: string, tombstoned: boolean, changed: boolean,
   *   entryCount: number, tombstoneCount: number }>}
   */
  const remove = async (input) => {
    const params =
      typeof input === 'object' && input !== null && !Array.isArray(input) ? input : null
    if (params === null) {
      throw new PrMapValidationError('payload', 'bad_payload', 0, { face: PR_MAP_DELETE_REQUEST })
    }
    const verdict = validatePrMapKey(params.projectId)
    if (!verdict.ok) {
      throw new PrMapValidationError(verdict.field, verdict.reason, verdict.length, {
        face: PR_MAP_DELETE_REQUEST
      })
    }
    assertPrMapKeys(params, PR_MAP_DELETE_KEYS, PR_MAP_DELETE_REQUEST)
    if (!canPersist) {
      throw new PrMapValidationError('payload', 'kv_unavailable', 0, {
        face: PR_MAP_DELETE_REQUEST
      })
    }
    const { map, kvError } = await runtime()
    if (kvError) {
      throw new PrMapValidationError('payload', 'kv_unavailable', 0, {
        face: PR_MAP_DELETE_REQUEST
      })
    }
    const projectId = verdict.projectId
    const hasRuntime = Object.hasOwn(map, projectId)
    const shadowsDefault = Object.hasOwn(base, projectId)
    let next = map
    let tombstoned = false
    let changed = false
    if (hasRuntime && shadowsDefault && isTombstone(map[projectId])) {
      tombstoned = true // 重复注销：已经是关的，不再写一遍（changed=false 就是幂等线索）。
    } else if (hasRuntime) {
      if (shadowsDefault) {
        next = { ...map, [projectId]: TOMBSTONE_ENTRY } // 运行期那层删掉，但要留标记遮住默认项。
        tombstoned = true
      } else {
        next = { ...map } // 没有第二层要遮蔽 → 物理删，名额也还得干净。
        delete next[projectId]
      }
      changed = true
    } else if (shadowsDefault) {
      next = { ...map, [projectId]: TOMBSTONE_ENTRY } // D59 的核心：源码默认项删得掉了。
      tombstoned = true
      changed = true
    }
    if (changed) {await store.kvSet(kvKey, next)}
    return {
      projectId,
      tombstoned,
      changed,
      entryCount: countLive(next),
      tombstoneCount: Object.values(next).filter(isTombstone).length
    }
  }

  return { canPersist, runtime, list, resolve, upsert, remove, defaults: base, kvKey, maxEntries }
}
