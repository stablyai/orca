/**
 * F-740 §2.1：PR 映射的两份入参键清单与两个请求面名——**纯常量叶子**。本文件只 import
 * `shared/fleet-protocol.mjs`（它自己没有任何 import），绝不 import pr-map 侧任何东西。
 *
 * 为什么这一层要单独存在：`bad_payload` 的文案要说清两个面各接受哪些键，而文案住在 pr-map-errors.mjs。
 * 清单若住在 pr-map.mjs，errors 就只能反向 import 它 ⇒ 模块环（F-738 搬薄拒绝面留下的那条）。方向现在
 * 是 `pr-map.mjs → pr-map-keys.mjs ← pr-map-errors.mjs`，pr-map.mjs 把这几个名字原样再导出，
 * 现读的调用方一行引用都不用改。
 *
 * 清单仍然只有一份：pr-map.mjs 的 FIELD_SPECS 按这里的字段名顺序组装「限额 + 校验器」，所以「加一个
 * 合法键」会让校验与文案一起变，写不出 F-738 §2.3 刚消灭的那种第二份事实。
 */
import { REQUESTS } from '../../shared/fleet-protocol.mjs'

/** 写入口的字段名顺序表：清单的唯一定义点（顺序 = 缺键时先报谁），四键的限额与校验器在 pr-map.mjs。 */
export const PR_MAP_SET_KEYS = Object.freeze(['projectId', 'upstream', 'fork', 'base'])
/** 注销面只该有一个入参，多给的任何键都只可能是误解。 */
export const PR_MAP_DELETE_KEYS = Object.freeze(['projectId'])
/**
 * D59 注销请求面名。**值取自 shared 契约的 `REQUESTS.prMapDelete`**——面名从头到尾只有一处字面量
 * （T-116 那一轮 `shared/` 冻结在并发任务手上，所以先在实现侧落地；合并后契约已收下这个键）。
 * 面名在这里定义、由 pr-map.mjs 再导出，是为了让注册处（`worker/main.mjs`）与实现共用同一个标识符，
 * 而不是各写各的。
 */
export const PR_MAP_DELETE_REQUEST = REQUESTS.prMapDelete
/** 写入口的请求面名，与上面注销面同一形状：`face` 与 `main.mjs` 的注册处共用标识符，不留第二处字面量。 */
export const PR_MAP_SET_REQUEST = REQUESTS.setPrMap
