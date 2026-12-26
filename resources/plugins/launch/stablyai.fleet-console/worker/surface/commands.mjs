/**
 * F-506 命令 handler（manifest `contributes.commands` ↔ worker `commands.register` ↔
 * 面板/编辑器的 fleet.command 请求，三处同一个实现）。
 *
 * 宿主事实（orca src 证据）：
 * - `orca.commands.register(commandId, handler)`（shared/plugins/workers/plugin-worker-orca-api.ts，
 *   本地类型 .orca/types/orca-worker/index.d.ts 的 OrcaWorkerApi.commands）：handler 返回
 *   **字符串**时 Orca 原样展示（`String result is shown as-is`），非字符串按 JSON 展示——所以
 *   命令面板路径返回 message 字符串；fleet.command 请求路径返回协议对象
 *   `{ ok, command, message }`（shared/fleet-protocol.mjs）。
 * - handler 的 context 只有 `{ signal }`，命令面板不带 args；args 只能从 fleet.command
 *   请求面传（面板/编辑器 → worker）。
 * - `editor.open` params `{ workspaceId, path }`（path 相对工作区、必须落在其内），
 *   capability `workspace:write`、since host API 1.3、worker-only
 *   （shared/plugins/workers/plugin-host-api-workspace-methods.ts:267-278,367-376、
 *   main/plugins/workers/host-api/plugin-host-workspace-method-bindings.ts:201-205）；
 *   `workspace.readContext` 返回 `{ workspaceId?, branch, displayName, terminals }`
 *   （workspaceId 字段 host API 1.7 起，见 plugin-host-api-workspace-context.ts:13-17）。
 *
 * 命令 → 映射（逐条）：
 * | 命令 | 映射 |
 * | fleet.openBoard | workspaceId: args → 项目主工作区（隐式锚点是任务工作树时改锚，D63/C）→
 * |   storage('boardWorkspaceId') / readContext 焦点（任务工作树兜底，文案点名）→
 * |   **F-704 兜底链**：project.list 选项目 → 该项目主工作区 → workspace.open（详见 F-704 段）；
 * |   path: args → storage('boardPath') → 默认 'fleet.fleet'（.fleet 是 customEditor 入口，
 * |   内容不被读取）→ 存在性核验（D63/A，三态：exists / missing / unknown）→
 * |   **F-704 存根**：确认 missing 且本机可写就建空入口文件再核验一次 → 目标不是当前焦点就
 * |   workspace.open 切到前台（T-157，见 bringToFront）→ host.call('editor.open')
 * |   → 三档返回（D76）：已核验 `{ok:true}` / 未核验 `{ok:true, unverified:true, note}` / 失败抛
 * |   `board_missing` |
 * | fleet.newTask | 带 {title,prompt} 时走 fleet.createTask 同一实现（task-actions.createTask，
 * |   含校验/落库/推快照）；不带参数返回新建指引文本（面板/看板各自有表单入口） |
 * | fleet.cleanup | worker/surface/cleanup.mjs：单任务 args.taskId → {message,path}；无参 → 汇总 |
 * | fleet.showRunning | observer.snapshot() → `运行中 used / 名额 cap` + running lane 前 5 条 |
 * | fleet.showAttention | needs_you + review lane 计数与前 5 条 |
 *
 * D61：`run()` 派发前先过 args 校验（见 COMMAND_ARGS）——**已知键类型不对就 invalid_params 拒在
 * 入口，绝不换个问题答**。真机踩法（审计 §45.5）：`tasks.id` 是 INTEGER 主键、人类键在 `task_id`
 * TEXT 列，调用方从库里取了 id 传成数字 104，旧分流只看 `typeof === 'string'`，于是静默掉进无参
 * 汇总分支，7742ms 后返回 94 行聚合答案。这是 D49（fleet.action 未知键静默丢弃）的另一半：
 * D49 管未知键，这里管已知键的类型。
 *
 * D63：openBoard 的真机谎言——宿主对「形状合法但文件不存在」的 editor.open 不报错，插件把「没抛
 * 异常」抄成 ok:true，同时隐式锚点落到短命的 agent-T-* 任务工作树（审计 §46.2）。现在先核验存在性、
 * 再按「项目主工作区优先」改锚，且**每一句文案都带解析出的绝对路径与工作区别名**；确认不存在出
 * `board_missing`，探测通道本身坏了则按 D76 走「未核验的成功」——两种降级态不许互相冒充。
 * D70：回收汇总的「未逐一核查」逐行标记在真机不可达（预览只渲染前 5 行，而那 5 行必然已探测），
 * 所以预算结论改由 `cleanup.list().scanned` 写进消息**头部**；全核查时一字不提，静默即准确。
 *
 * D76：`unknown` **不是**失败。D63 那一版在 `editor.open` 已经发出去之后仍无条件抛
 * `board_unverified`，而远端宿主（hostId 非 `local`）的探针永远只能给 `unknown`——于是每一次
 * **成功**的面板切换都以报错收场：用户看到错误，看板却已经切过去了。现在 unknown 且宿主接住了请求
 * ⇒ 返回 `{ok:true, unverified:true, note}`，显示层由此分得清**已核验成功 / 未核验成功 / 失败**
 * 三档：不许把未核验冒成已核验（反向撒谎），也不许把成功冒成失败。宿主自己拒绝请求时照旧抛错——
 * 那种情况下面板确实没切，报错才是真话。
 *
 * F-704：开板入口原先硬依赖「用户已经聚焦在某个项目里」——args / storage / 焦点三档全空就直接抛
 * 「没有活动工作区」。主区看板只能靠 `.fleet` 文件 + `editor.open`（`contributes.panels` 是侧栏面板，
 * 撑不起主区），所以「得有一个工作区」是宿主结构、绕不开；能绕开的是**由插件自己锚定一个**。现在三档
 * 全空后追加兜底：`project.list` → 选项目（库里最近活跃任务所属项目优先，其次 `project.list` 首项）→
 * `workspace.list` 取该项目主工作区 → `workspace.open` → 交回**既有**核验链。
 * 取舍：snapshot 是**全库**任务 + 全部项目，锚到哪个项目都能看到跨项目全量，锚点只是「开门的那扇门」，
 * 所以宁可锚到一个次优项目，也不把开板按钮做成报错——但**选不出就不猜**（project.list 没答话 / 零项目 /
 * workspace.list 没答话 / 项目名下确实没有可用工作区，四档各报各的，文案点名怎么解）：探测通道坏了是
 * 「看不见」，目录答了话挑不出行才是「没有」，把前者报成后者等于撒谎，还会把人赶去建一个本来就存在的工作区。
 * 兜底会 `workspace.open` 动用户窗口状态，因此**只挂在
 * 显式命令调用上**，绝不挂到轮询 / 事件 / 钩子；args / storage / 焦点任一命中时一次 `project.list` 都不发。
 * 另一半是存根：核验为 `missing` 且目标在**本机可写**工作区时，代建一个空 `fleet.fleet`（内容不被看板读取，
 * 只当 customEditor 入口）并记 `board.stub_created` 审计，再核验一次；建不成仍回 `board_missing`。远端宿主
 * 的探针出的是 `unknown` 而不是 `missing`，结构上就到不了写文件这一步——不许拿本机写文件冒充远端可达。
 */

import { promises as nodeFsPromises } from 'node:fs'

import { CREATE_TASK_PARAM_KEYS } from '../host/task-actions.mjs'
import { statusPulse } from './status-bar.mjs'

/** manifest contributes.commands 的 id 全集（两边必须一致，测试钉死）。 */
export const FLEET_COMMANDS = Object.freeze({
  openBoard: 'fleet.openBoard',
  newTask: 'fleet.newTask',
  cleanup: 'fleet.cleanup',
  showRunning: 'fleet.showRunning',
  showAttention: 'fleet.showAttention'
})

/** .fleet 看板入口文件的默认路径（相对工作区根；内容不被看板读取，只当 customEditor 入口）。 */
export const DEFAULT_BOARD_PATH = 'fleet.fleet'
/** storage 里可覆盖 openBoard 目标的两个键。 */
export const BOARD_STORAGE_KEYS = Object.freeze({
  workspaceId: 'boardWorkspaceId',
  path: 'boardPath'
})

/**
 * F-704：插件替用户建过看板入口文件的审计 kind。看板要能回答「这个文件是谁写的」——写用户仓库是
 * 有后果的动作，账目必须落在只 append 的 audit 表里，而不是只活在一次性文案里。
 */
export const BOARD_STUB_AUDIT_KIND = 'board.stub_created'

/** 列表命令单条消息最多展开的任务数（命令面板/提示行宽度有限）。 */
const LIST_PREVIEW = 5

/** 校验表的类型名 → 错误文案的人话说法（只报类型，绝不回显值——沿用 D49 的脱敏口径）。 */
const TYPE_NAMES = Object.freeze({ string: '文本', any: '任意' })
const typeName = (type) => TYPE_NAMES[type] ?? type

/**
 * newTask 自己读得懂的两个键（D61 原口径：类型不对就在入口拒，不进 handler，也不去碰 createTask）。
 * 其余键**只登记键名**，值校验一律留在 fleet.createTask——在这儿重复一遍判据只会让两处漂移。
 */
const NEW_TASK_OWN_KEYS = Object.freeze({
  title: Object.freeze({ type: 'string' }),
  prompt: Object.freeze({ type: 'string' })
})

/**
 * newTask 的 args 键表**从 `CREATE_TASK_PARAM_KEYS` 导出**（F-736）：转交面与 fleet.createTask 共用
 * 同一份键集事实，别再手抄第二张清单。createTask 自管的键在这里标 `type: 'any'`，含义是「键名已知、
 * 值由 fleet.createTask 校」，`assertCommandArgs` 见 `'any'` 就跳过类型判据（null / undefined
 * 表示「这一项没给」是 createTask 的既有契约，这里不许顺带收紧）。
 */
const newTaskArgKeys = Object.freeze(
  Object.fromEntries(
    CREATE_TASK_PARAM_KEYS.map((key) => [
      key,
      NEW_TASK_OWN_KEYS[key] ?? Object.freeze({ type: 'any' })
    ])
  )
)

/**
 * D61：fleet.command 的 args 校验表（**已知键类型不对就显式失败**，闭集命令连未知键一起拒）。
 * 与 D49 的分工：D49 管 fleet.action 的未知键，这里管 fleet.command 的已知键类型。真机证据
 * （审计 §45.5）：调用方把 `tasks.id`（INTEGER 主键）当 taskId 传成数字 104，旧分流只看
 * `typeof === 'string'`，于是静默掉进无参汇总分支，7742ms 后答的是「全部待回收」而不是它问的那一个任务。
 * 静默换题比报错难查一个数量级，所以这里一律 invalid_params 拒在入口，不进任何 handler。
 *
 * - `closed: true`：该命令的 args 键全集就是这里列的这些，多一个都拒。
 * - `delegatesTo`（fleet.newTask，F-736）：键表从 `CREATE_TASK_PARAM_KEYS` 导出，与 fleet.createTask
 *   同一份事实。未知键在**转交之前**就在这里拒（handler 一次都不进），文案点明口径归 createTask——
 *   以前那格是 `closed: false`，读代码的人会以为「这个面的键没人管」，而真机后果是 `{maxTurn: 400}`
 *   拼错一个字母就按默认回合数建单派发出去。
 * - 表里没有的命令（showRunning / showAttention）不读 args，不校。
 */
const COMMAND_ARGS = Object.freeze({
  [FLEET_COMMANDS.openBoard]: Object.freeze({
    closed: true,
    keys: Object.freeze({
      workspaceId: Object.freeze({ type: 'string' }),
      path: Object.freeze({ type: 'string' })
    })
  }),
  [FLEET_COMMANDS.newTask]: Object.freeze({
    closed: true,
    delegatesTo: 'fleet.createTask',
    keys: newTaskArgKeys
  }),
  [FLEET_COMMANDS.cleanup]: Object.freeze({
    closed: true,
    keys: Object.freeze({
      taskId: Object.freeze({ type: 'string', nonEmpty: true })
    })
  })
})

/** 已知键的正确形态说明：类型不对时点名指路（数字 taskId 是最难自查的那一种）。 */
function shapeHint(name, key) {
  if (name === FLEET_COMMANDS.cleanup && key === 'taskId') {
    return 'taskId 必须是文本键，如 "T-104"；注意 tasks.id 是数字主键、看板用的是 task_id 文本'
  }
  return null
}

/** 值传回来的 JS 类型名（错误文案点名「你传了什么」；只报类型，绝不回显值）。 */
function typeOfValue(value) {
  if (value === null) {return 'null'}
  if (Array.isArray(value)) {return 'array'}
  return typeof value
}

/** 该命令 args 的接受形态（人话，用于错误文案）。 */
function acceptedArgsText(spec) {
  const entries = Object.entries(spec.keys)
  if (entries.length === 0) {return '不接受任何键'}
  const listed = entries.map(
    ([key, rule]) => `${key}: ${typeName(rule.type)}${rule.nonEmpty ? '（非空）' : '（可省略）'}`
  )
  const owner = spec.delegatesTo ?? null
  return `只接受 ${listed.join('、')}${owner === null ? '' : `（值校验同 ${owner}）`}`
}

function invalidParams(message) {
  return Object.assign(new Error(message), { code: 'invalid_params' })
}

/**
 * args 闭集 / 类型校验（D61），在 handler 之前跑——所以错误的入参既不会读库，也不会 spawn 扫描，
 * 更不会「答成另一道题」。
 * @param {string} name 命令 id
 * @param {unknown} args 面板/编辑器传来的 args
 */
function assertCommandArgs(name, args) {
  const spec = COMMAND_ARGS[name]
  if (spec === undefined) {return}
  if (args === undefined || args === null) {return}
  if (typeof args !== 'object' || Array.isArray(args)) {
    throw invalidParams(
      `fleet.command ${name}: args 必须是对象或整个省略（收到 ${typeOfValue(args)}）——` +
        `该命令的 args ${acceptedArgsText(spec)}`
    )
  }
  const accepted = Object.keys(spec.keys)
  const unknown = Object.keys(args).filter((key) => !accepted.includes(key))
  if (spec.closed && unknown.length > 0) {
    throw invalidParams(
      `fleet.command ${name}: args 有未知键 ${unknown.map((key) => `"${key}"`).join('、')}——` +
        `该命令的 args ${acceptedArgsText(spec)}。未知键既不会被采信、也不会被静默丢掉后按无参形态跑，` +
        `因此本次已拒绝执行`
    )
  }
  for (const [key, rule] of Object.entries(spec.keys)) {
    const value = args[key]
    if (value === undefined) {continue}
    // 'any' = 键名已知、值校验转交 fleet.createTask（F-736）：这里重复判据只会两处漂移。
    if (rule.type === 'any') {continue}
    if (typeof value !== rule.type) {
      const hint = shapeHint(name, key)
      throw invalidParams(
        `fleet.command ${name}: args.${key} 类型不对（收到 ${typeOfValue(value)}，应为${typeName(rule.type)}）——${ 
          hint === null ? '' : `${hint}；` 
          }该命令的 args ${acceptedArgsText(spec)}。已拒绝执行，不做任何回退`
      )
    }
    if (rule.nonEmpty && typeof value === 'string' && value.trim() === '') {
      throw invalidParams(
        `fleet.command ${name}: args.${key} 是空串——${shapeHint(name, key) ?? `应为非空${typeName(rule.type)}`}；${ 
          name === FLEET_COMMANDS.cleanup
            ? '要全量汇总请整个省略 args（或传 {}），不要用空 taskId'
            : '该键不接受空串' 
          }。已拒绝执行`
      )
    }
  }
}

const previewTasks = (tasks, describe) =>
  tasks
    .slice(0, LIST_PREVIEW)
    .map(describe)
    .concat(tasks.length > LIST_PREVIEW ? [`… 共 ${tasks.length} 条`] : [])
    .join('；')

/**
 * D70：脏读预算的结论必须出现在**消息头部**。逐行 hint 里的「未逐一核查」是真机不可达的死代码：
 * list() 行序 = store 行序 = probeMany 的发车序，而 previewTasks 只渲染前 LIST_PREVIEW 行，
 * 于是被展示的行永远有真读数（真机 96 行 / message 长度 1233，「未逐一核查」出现 0 次）。
 * 全核查（unchecked=false）时这里出空串——不加「已全部核查」这类自证式免责声明，静默即准确。
 */
function budgetNote(scanned) {
  if (scanned === null || typeof scanned !== 'object' || scanned.unchecked !== true) {return ''}
  const int = (value) => (Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0)
  const probed = int(scanned.probed)
  const total = Math.max(int(scanned.total), probed)
  return `（脏读时间预算 ${int(scanned.budgetMs)}ms 已用尽，本轮只核查 ${probed}/${total} 棵，其余未核查）`
}

const describeTask = (task) => `${task.id} ${task.title ?? ''}`.trim()

/** storage KV 安全读（无 API / 读失败都当缺省）。 */
async function storageGet(storage, key) {
  if (!storage || typeof storage.get !== 'function') {return null}
  try {
    const value = await storage.get(key)
    return typeof value === 'string' && value !== '' ? value : null
  } catch {
    return null
  }
}

/**
 * D63：fleet 派发的任务工作树指纹。orca-runner 建工作区时 name = `agent-<taskId>`、
 * 分支 = `fleet-agent/agent-<taskId>`，目录尾段同名（真机 `…\orca-fleet-console\agent-T-110`）。
 * 看板入口文件住在**项目主工作区**的仓库根，而任务工作树是短命的——回收时整目录消失，把锚落在
 * 它上面，下一次派单之后就是 ENOENT。所以隐式锚点必须认出这一态并改锚。
 */
const TASK_WORKTREE_NAME = /^agent-/i
const TASK_WORKTREE_BRANCH = /^(refs\/heads\/)?fleet-agent\/agent-/i

function pathTail(value) {
  const text = String(value ?? '')
    .trim()
    .replace(/[\\/]+$/, '')
  if (text === '') {return ''}
  const parts = text.split(/[\\/]+/)
  return parts.at(-1) ?? ''
}

function isTaskWorktreeRow(row) {
  if (row === null || typeof row !== 'object') {return false}
  return (
    TASK_WORKTREE_NAME.test(String(row.name ?? '')) ||
    TASK_WORKTREE_NAME.test(pathTail(row.path)) ||
    TASK_WORKTREE_BRANCH.test(String(row.branch ?? ''))
  )
}

/** 工作区别名：侧栏显示的就是 name，退而求其次 branch，再退 workspaceId。 */
function workspaceAlias(row, fallbackId) {
  const name = typeof row?.name === 'string' ? row.name.trim() : ''
  const branch = typeof row?.branch === 'string' ? row.branch.trim() : ''
  return name !== '' ? name : branch !== '' ? branch : String(fallbackId ?? '')
}

/** 同一项目：host API 1.7 起有 projectId，1.5/1.6 只有 project 名；两者都缺就判不出，宁可不改锚。 */
function sameProject(row, other) {
  const projectId = typeof other.projectId === 'string' ? other.projectId : ''
  if (projectId !== '' && projectId === row.projectId) {return true}
  const project = typeof other.project === 'string' ? other.project : ''
  return project !== '' && project === row.project
}

/**
 * 两条行**确实**属于不同项目才为真；任何一边缺项目字段就返回 false（判不出 ≠ 不同项目）——
 * 切前台那一步不许拿「猜出来的项目关系」当不动窗口的理由，也不许当动窗口的理由。
 */
function certainlyOtherProject(row, other) {
  if (row === null || typeof row !== 'object' || other === null || typeof other !== 'object') {
    return false
  }
  const projectId = (value) => (typeof value === 'string' ? value.trim() : '')
  const a = projectId(row.projectId)
  const b = projectId(other.projectId)
  if (a !== '' && b !== '') {return a !== b}
  const name = projectId(row.project)
  const otherName = projectId(other.project)
  if (name !== '' && otherName !== '') {return name !== otherName}
  return false
}

/** 终态任务：不会再有动静，选兜底锚点时先跳过（但要留作最后候选——全库都收口时它仍然是最像的线索）。 */
const CLOSED_TASK_STATUSES = new Set(['done', 'failed'])

/**
 * workspace.list 尽力而为：抛错或形状不对一律 null（=无从判断），绝不塌成「空目录」——
 * 塌成空会让改锚静默失效，和谎报成功一样难查。
 */
async function readWorkspaceCatalog(call) {
  if (typeof call !== 'function') {return null}
  try {
    const listed = await call('workspace.list', {})
    return Array.isArray(listed?.workspaces) ? listed.workspaces : null
  } catch {
    return null
  }
}

const rowById = (catalog, id) =>
  Array.isArray(catalog) ? (catalog.find((row) => row?.id === id) ?? null) : null

/** 项目主工作区候选：同项目、非任务工作树、带可用 path 的第一行。 */
function mainWorkspaceRow(catalog, row) {
  if (!Array.isArray(catalog) || row === null || typeof row !== 'object') {return null}
  return (
    catalog.find(
      (other) =>
        other?.id !== row.id &&
        sameProject(row, other) &&
        typeof other.path === 'string' &&
        other.path.trim() !== '' &&
        !isTaskWorktreeRow(other)
    ) ?? null
  )
}

/**
 * F-704：project.list 尽力而为——抛错、被 host.has 拒（宿主低于 1.7 / 没授予 workspace:read）、
 * 形状不对一律 null（=无从判断），**绝不塌成空列表**。塌成空会把「探测通道坏了」报成「你一个项目
 * 都没有」，把人赶去建一个本来就存在的项目——和 D63 的三态是同一个道理。
 * @returns {Promise<Array<{id?: string, name?: string, hostId?: string|null}>|null>}
 */
async function readProjectCatalog(call) {
  if (typeof call !== 'function') {return null}
  try {
    const listed = await call('project.list', {})
    return Array.isArray(listed?.projects) ? listed.projects : null
  } catch {
    return null
  }
}

/**
 * F-704 兜底档一：库里「最近有动静的非终态任务」所属项目。`store.listTasks()` 的行序就是
 * updated_at DESC，所以第一条未收口的任务就是用户此刻最可能在干的事。读不到一律 null
 * （没 store / 抛错 / 形状不对 / 全是空 projectId），退到 project.list 首项，绝不猜。
 */
async function recentActiveProjectId(store) {
  const listTasks = store?.listTasks
  if (typeof listTasks !== 'function') {return null}
  try {
    const rows = await store.listTasks()
    if (!Array.isArray(rows)) {return null}
    let newest = null
    for (const row of rows) {
      const projectId = typeof row?.projectId === 'string' ? row.projectId.trim() : ''
      if (projectId === '') {continue}
      newest ??= projectId
      if (!CLOSED_TASK_STATUSES.has(row?.status)) {return projectId}
    }
    return newest
  } catch {
    return null
  }
}

/**
 * F-704：某项目在 workspace.list 里的锚点行。同项目口径复用 sameProject（1.7 的 projectId，
 * 旧宿主退 project 名）；优先非任务工作树（agent-T-* 随回收即消失，D63 的教训），其次带 path 的
 * 任意行，最后才接受没有 path 的行（远端宿主本机 fs 看不见 → 探针出 unknown → D76 未核验成功）。
 */
function projectAnchorRow(catalog, project) {
  if (!Array.isArray(catalog)) {return null}
  const asRow = { projectId: project?.id, project: project?.name }
  const rows = catalog.filter(
    (row) => row !== null && typeof row === 'object' && sameProject(row, asRow)
  )
  const usable = rows.filter((row) => typeof row.path === 'string' && row.path.trim() !== '')
  return usable.find((row) => !isTaskWorktreeRow(row)) ?? usable[0] ?? rows[0] ?? null
}

/** 这几个 errno 说明「目录在场但写不动」（只读挂载 / 权限），文案要把它跟「意外故障」分开说。 */
const READ_ONLY_WRITE_CODES = new Set(['EROFS', 'EACCES', 'EPERM'])

/**
 * F-704：代建空看板入口文件。走到这里的前提是探针**确认** missing（`unknown` 到不了这一步），
 * 而 missing 又要求本机宿主 + 工作区内相对路径 + 绝对路径可解析，所以远端宿主天然被挡在外面。
 * flag `wx`（独占创建）而不是 `w`：探针与落笔之间若别人已经建好，宁可认「它本来就在」，也不能把
 * 别人的内容 truncate 成空——.fleet 内容虽然不被看板读取，路径却可能被别的工具占用。
 * @param {{ writeFile?: (path: string, data: string, opts: object) => Promise<unknown> }} fsDeps
 * @param {string} abs
 * @returns {Promise<{ outcome: 'created'|'present'|'failed', reason: string }>}
 */
async function createBoardStub(fsDeps, abs) {
  if (typeof fsDeps?.writeFile !== 'function') {
    return { outcome: 'failed', reason: '插件侧没有可用的文件写入通道' }
  }
  try {
    await fsDeps.writeFile(abs, '', { flag: 'wx' })
    return { outcome: 'created', reason: '' }
  } catch (cause) {
    const code = cause?.code
    if (code === 'EEXIST') {
      return { outcome: 'present', reason: '文件在这一步之前已经存在' }
    }
    const message = cause instanceof Error ? cause.message : String(cause)
    const label = READ_ONLY_WRITE_CODES.has(code)
      ? `目标工作区只读或权限不足（${code}）`
      : `新建文件失败（${code ?? '未知'}）`
    return { outcome: 'failed', reason: `${label}：${message}` }
  }
}

/** F-704：兜底也选不出锚点时的四档报错——每一档点名**它自己那一种**解法，且都保留旧关键词「没有活动工作区」。 */
function noAnchorText(why, projectCount) {
  if (why === 'project-unreadable') {
    return (
      'fleet.openBoard: 没有活动工作区，兜底锚点也无从解析——project.list 没有答话' +
      '（宿主低于 host API 1.7，或没授予 workspace:read）。出路：显式传 {workspaceId, path} 直接' +
      '指名工作区与入口文件（这条路不依赖 project.list）；或把 Orca 升到支持 project.list 的版本'
    )
  }
  if (why === 'workspace-unreadable') {
    return (
      'fleet.openBoard: 没有活动工作区，兜底锚点也无从解析——workspace.list 没有答话（抛错，' +
      '或回来的形状里没有 workspaces 数组），' +
      `project.list 的 ${projectCount} 个项目名下究竟有没有工作区，插件是看不见，不是看见了说没有，` +
      '所以这里不下结论。出路：显式传 {workspaceId, path} 指名工作区与入口文件' +
      '（这条路不依赖 workspace.list）；或把 Orca 升到 workspace.list 能正常答话的版本后重试'
    )
  }
  if (why === 'no-workspace') {
    return (
      `fleet.openBoard: 没有活动工作区，project.list 的 ${projectCount} 个项目在 workspace.list 里` +
      '都还没有工作区，兜底锚点选不出来。出路：先给任意一个项目建一个工作区/工作树（Orca 左栏项目' +
      '菜单），或显式传 {workspaceId, path} 指名一个已经存在的工作区'
    )
  }
  return (
    'fleet.openBoard: 没有活动工作区，宿主上也是一个项目都没有，兜底锚点无从选起。' +
    '先添加项目（看板要落在某个仓库的工作区里才能开主区 tab），' +
    '或显式传 {workspaceId, path} 指名现成的工作区与入口文件'
  )
}

/** 展示与探测用的绝对路径：跟随工作区 path 自己的分隔符风格（Windows 的 fs 两种斜杠都吃）。 */
function joinWorkspacePath(base, rel) {
  const head = String(base ?? '')
    .trim()
    .replace(/[\\/]+$/, '')
  const tail = String(rel ?? '')
    .trim()
    .replace(/^[\\/]+/, '')
  if (head === '' || tail === '') {return null}
  return `${head}${head.includes('\\') ? '\\' : '/'}${tail}`
}

/** 越界 path（绝对、盘符、含 `..`）不在插件侧下结论——宿主那句文案已经很好，交给它判定。 */
function isInsideWorkspacePath(rel) {
  const text = String(rel ?? '')
  if (text === '' || text.includes('\u0000')) {return false}
  if (text.startsWith('/') || text.startsWith('\\')) {return false}
  if (/^[A-Za-z]:/.test(text)) {return false}
  return !text.split(/[\\/]+/).includes('..')
}

/** 宿主身份判定（hostId=local 或旧行没记宿主）。**只是身份**——能不能核验见 canStatWorkspace。 */
function isLocalHostId(hostId) {
  return hostId === 'local' || hostId === null || hostId === undefined
}

/**
 * D76：「能不能核验」不等于「是不是本机」。本机宿主的 path 才在 worker 的 node:fs 视野里，但手里还
 * 得有 stat 通道才算能核验；远端宿主即便本机 fs 对同名路径有读数也一概不算证据（那是另一台机器）。
 * 判 false 时探针只能出 `unknown`，绝不能塌成 `exists` 或 `missing`。
 * @param {object|null} row 工作区行 @param {{stat?:Function}} fsDeps
 */
function canStatWorkspace(row, fsDeps) {
  return isLocalHostId(row?.hostId) && typeof fsDeps?.stat === 'function'
}

/**
 * D63/A：打开前的存在性探测，三态而非布尔——`unknown`（无从判断）**绝不许**塌成 `missing`，
 * 否则探测通道坏了会被冒报成「文件不存在」，把人往错的方向赶（反过来把它冒报成「在」同样是撒谎，
 * 见 D76：unknown 走「未核验的成功」）。
 * WHY `node:fs` 而不是 host call：worker 侧 host call 面没有文件读取（只有 `workspace.readContext`
 * 与 `files.saveAs`，见 worker/host/task-actions.mjs:575-581 同结论），列目录类方法一个都没暴露。
 * @param {{ stat?: (path: string) => Promise<unknown> }} fsDeps
 * @param {string|null} abs
 * @param {object|null} row 工作区行（取 hostId 判本机）
 * @param {string} boardPath 待打开的工作区相对路径
 * @returns {Promise<{ state: 'exists'|'missing'|'unknown', reason: string }>}
 */
async function probeBoardFile(fsDeps, abs, row, boardPath) {
  if (!isInsideWorkspacePath(boardPath)) {
    return { state: 'unknown', reason: 'path 不是工作区内的相对路径，交给宿主判定' }
  }
  if (abs === null) {return { state: 'unknown', reason: 'workspace.list 没给出该工作区的绝对路径' }}
  if (!canStatWorkspace(row, fsDeps)) {
    return {
      state: 'unknown',
      reason: isLocalHostId(row?.hostId)
        ? '没有可用的文件探测通道'
        : `该工作区在 ${row.hostId} 宿主上，插件 worker 的本地文件系统看不见`
    }
  }
  try {
    await fsDeps.stat(abs)
    return { state: 'exists', reason: '' }
  } catch (cause) {
    const code = cause?.code
    if (code === 'ENOENT' || code === 'ENOTDIR') {return { state: 'missing', reason: '' }}
    return {
      state: 'unknown',
      reason: `文件探测本身失败（${code ?? '未知'}：${cause instanceof Error ? cause.message : String(cause)}）`
    }
  }
}

/**
 * 命令注册/分发器。
 * @param {{ orca: any, call: ((method: string, params: unknown) => Promise<unknown>)|null,
 *   store: object, observer: { snapshot: () => Promise<any> },
 *   taskActions: { createTask: (input: unknown) => Promise<{ taskId: string }> },
 *   cleanup: { hintFor: (id: string) => Promise<{hint: string, path: string|null}|null>,
 *     list: () => Promise<{ count: number, items: Array<{id: string, hint: string, path: string|null}>,
 *       gone?: number, unknown?: number,
 *       scanned?: { probed: number, total: number, budgetMs: number, unchecked: boolean } }> },
 *   fs?: { stat?: (path: string) => Promise<unknown> } }} deps
 *   call=null（宿主不支持 host.call）时依赖 host call 的命令抛 unavailable 风格错误，其余命令照常。
 *   `fs` 只为测试注入而存在（D63 的存在性探测通道 + F-704 的存根写入通道），生产走 node:fs/promises。
 *   `store` 只有 openBoard 的兜底链读它（F-704：最近活跃任务的 projectId + 存根审计），缺它一律降级
 *   到 project.list 首项 / 不记审计，绝不报错——账目是伴生信息，不是开板的先决条件。
 *   `cleanup.list()` 的 `scanned`（D70）与 `gone`/`unknown`（F-758）都是可选字段：缺它 = 无从判断，
 *   按旧文案出，不降级报错。
 */
export function createSurfaceCommands({
  orca,
  call,
  store = null,
  observer,
  taskActions,
  cleanup,
  fs = null
}) {
  const storage = orca?.storage ?? null
  const fsDeps = fs ?? nodeFsPromises

  /** 一条审计，任何失败都不许把开板弄崩（写侧的账目是伴生信息，不是执行结果）。 */
  async function audit(kind, detail) {
    try {
      await store?.appendAudit?.(kind, detail)
    } catch {
      // 审计写不进去不该回滚已经发生的文件事实；文案里照样有这一条。
    }
  }

  /**
   * F-704 兜底锚点：`project.list` → 选项目 → 该项目主工作区 → `workspace.open`。
   *
   * **只允许 openBoard 在 args / storage / 焦点三档全空时调用**——它会 `workspace.open` 把该工作区
   * 切到前台，动用户窗口状态，挂到轮询 / 事件 / 钩子上就是「看板自己跳出来」。
   * 判定顺序与不选别的项目的理由：
   * 1. 库里最近有动静的非终态任务所属项目（`store.listTasks()` 行序 = updated_at DESC）——用户此刻
   *    最可能在干的事。前提是这个项目还在 `project.list` 里；已删项目不能当门，否则 `editor.open`
   *    只会报「This window does not list …」。
   * 2. 其余按 `project.list` 原序逐个试。
   * 3. 项目名下解析不出工作区就跳过它（试下一个）——硬锚一个 host 不认识的 workspaceId 不比报错更好。
   * 为什么不选别的项目：snapshot 是**全库**任务 + 全部项目，锚点只决定「从哪扇门进主区」，进来看到的
   * 跨项目全量完全一样，所以次优锚点没有信息损失；反过来「猜一个没在 project.list 里的 id」有损失。
   * @param {Array<object>|null} catalog workspace.list 的行（null = 探测坏了 → 独立报 workspace-unreadable，
   *   绝不退化成「只看 id」，也不许报成「项目都没有工作区」）
   * @returns {Promise<{ok: true, workspaceId: string, note: string}|{ok: false, why: string, count: number}>}
   */
  async function anchorByProjectFallback(catalog) {
    const projects = await readProjectCatalog(call)
    if (projects === null) {return { ok: false, why: 'project-unreadable', count: 0 }}
    if (projects.length === 0) {return { ok: false, why: 'no-project', count: 0 }}
    /*
     * catalog === null 是「workspace.list 探测坏了」，不是「每个项目都解析不出工作区」——projectAnchorRow
     * 对 null 一律给 null，走完循环就正好把看不见冒充成没有（同 D63/D76：unknown 不许塌成 missing）。
     * 单独成档，各说各的出路；旧 'no-workspace' 只留给「答了话、确实挑不出可用行」。
     */
    if (catalog === null) {
      return { ok: false, why: 'workspace-unreadable', count: projects.length }
    }
    const preferred = await recentActiveProjectId(store)
    const picked =
      preferred === null ? null : (projects.find((project) => project?.id === preferred) ?? null)
    const ranked =
      picked === null
        ? [...projects]
        : [picked, ...projects.filter((project) => project !== picked)]
    const skipped = []
    for (const project of ranked) {
      const row = projectAnchorRow(catalog, project)
      if (row === null || typeof row.id !== 'string' || row.id === '') {
        skipped.push(project?.id ?? '(无名项目)')
        continue
      }
      const label =
        typeof project?.name === 'string' && project.name.trim() !== ''
          ? project.name.trim()
          : String(project?.id ?? '(无名项目)')
      const via =
        picked !== null && project === picked
          ? '库里最近活跃任务所属项目'
          : `project.list 第 ${projects.indexOf(project) + 1} 项`
      let shown = { done: true, message: '' }
      try {
        await call('workspace.open', { workspaceId: row.id })
      } catch (cause) {
        // workspace.open 只是补上侧栏那一下点击；没成也不代表 editor.open 会失败，继续走核验链，
        // 但必须把「窗口没切」写进文案——不许把没做到的那一步瞒过去（同 D76 的口径）。
        shown = { done: false, message: cause instanceof Error ? cause.message : String(cause) }
      }
      const alias = workspaceAlias(row, row.id)
      const parts = [
        `本次没有活动工作区，锚点由兜底链选出：${via}「${label}」→ 工作区 ${alias}`,
        shown.done
          ? '已把它切到前台（这会动窗口状态，只在显式命令调用时发生）'
          : `切前台没成（${shown.message}），仍按既有链尝试打开`,
        skipped.length === 0
          ? ''
          : `已跳过 ${skipped.length} 个名下解析不出工作区的项目（${skipped.join('、')}）`
      ]
      return { ok: true, workspaceId: row.id, note: parts.filter((part) => part !== '').join('；') }
    }
    return { ok: false, why: 'no-workspace', count: projects.length }
  }

  /**
   * 打开 .fleet 作战地图（customEditor 入口）。
   *
   * D63：宿主对「形状合法但文件不存在」的打开**不报错**（editor.open 只要 path 相对且落在工作区内
   * 就回 `{opened:true}`），所以「没抛异常」从来不是打开成功——真机帧 host-frame-d63-enoent.png 上
   * 插件回 ok:true、宿主自己弹 ENOENT。这里在宣布成功之前先核验文件存在（三态探测，探测坏了不许
   * 冒成文件不存在），并把解析出的**绝对路径 + 工作区别名**写进每一句文案，让人看得见开的是哪里。
   *
   * 锚点解析链（F-704 起，逐级降级，全空才报错）：
   * `args.workspaceId` → `storage('boardWorkspaceId')` → `workspace.readContext` 焦点 →
   * **兜底链 `project.list` → 项目主工作区 → `workspace.open`**。前三档命中时一次 `project.list`
   * 都不发。
   *
   * T-157：锚点定下来不等于看得见——`editor.open` 打在**不是当前焦点**的工作区上不抛错，板子却开在
   * 用户没在看的那一格（真机 message 报「已打开作战地图」而界面上什么都没有）。所以在发打开请求之前
   * 比一次焦点，不同就 `workspace.open` 切过去；细节见 `bringToFront`。
   *
   * D76 返回形状（显示层按这三档区分，别只看 ok）：
   * - 已核验成功 `{ ok:true, command, message }`——探针确认文件在，**不带** `unverified`。
   * - 未核验成功 `{ ok:true, unverified:true, command, message, note }`——宿主接住了打开请求，
   *   但插件核验不了（远端宿主 / 探测通道坏了 / path 越界交给宿主判定）。`note` 是那句人话原因。
   * - 失败 = 抛错：`board_missing`（确认不存在且代建存根也没成）、`openFailure`（宿主自己拒绝）、
   *   `invalid_params`（含 F-704「兜底也选不出锚点」）、`unavailable`。已无 `board_unverified`——
   *   「不确定」不是失败，不再用抛错表达。
   */
  async function openBoard(args) {
    if (typeof call !== 'function') {
      throw Object.assign(new Error('fleet.openBoard: 宿主 host.call 不可用'), {
        code: 'unavailable'
      })
    }
    const params = typeof args === 'object' && args !== null ? args : {}
    const explicitId =
      typeof params.workspaceId === 'string' && params.workspaceId !== ''
        ? params.workspaceId
        : null
    const path =
      typeof params.path === 'string' && params.path !== ''
        ? params.path
        : ((await storageGet(storage, BOARD_STORAGE_KEYS.path)) ?? DEFAULT_BOARD_PATH)
    const catalog = await readWorkspaceCatalog(call)
    let workspaceId = explicitId ?? (await storageGet(storage, BOARD_STORAGE_KEYS.workspaceId))
    let anchorTier = explicitId !== null ? 'args' : workspaceId === null ? null : 'storage'
    /*
     * 当前焦点工作区：undefined = 这条链还没读过，null = 读了但无从得知。锚点链在下面读到的值
     * 直接复用，切前台前比较焦点时不再补发第二次 readContext。
     */
    let focus = undefined
    async function readFocus() {
      if (focus === undefined) {
        try {
          const context = await call('workspace.readContext', {})
          focus =
            typeof context?.workspaceId === 'string' && context.workspaceId !== ''
              ? context.workspaceId
              : null
        } catch {
          focus = null
        }
      }
      return focus
    }
    if (workspaceId === null) {
      workspaceId = await readFocus()
      if (workspaceId !== null) {anchorTier = 'focus'}
    }
    /* F-704：三档全空才兜底——开板入口不再要求用户「必须先聚焦在某个项目里」。 */
    let anchorNote = null
    /** 兜底链自己已经 workspace.open 过一次，切前台这一步就不来第二遍（同 id 才算）。 */
    let frontedBy = null
    if (workspaceId === null) {
      const anchored = await anchorByProjectFallback(catalog)
      if (anchored.ok !== true) {
        throw Object.assign(new Error(noAnchorText(anchored.why, anchored.count)), {
          code: 'invalid_params'
        })
      }
      workspaceId = anchored.workspaceId
      anchorTier = 'fallback'
      anchorNote = anchored.note
      frontedBy = anchored.workspaceId
    }
    const primary = rowById(catalog, workspaceId) ?? { id: workspaceId }
    /*
     * D63/C 锚点优先级：**显式 args > 项目主工作区 > storage/焦点（任务工作树兜底）**。
     * 取舍：改锚只在隐式链（storage / readContext 焦点）上做，且只在它**确实是任务工作树**时——
     * 不加条件地「优先主工作区」会把本来已经指向主工作区的调用改到同项目的另一个工作树去；
     * 显式 args 是调用方的明确意图，绝不改锚（只在文案里点名它是任务工作树）。
     * 任务工作树留在候选链末尾兜底：确实有仓库把 .fleet 只放在派生工作树里，排除掉会把这条路堵死，
     * 但走到它时文案必须点名，因为 agent-T-* 随任务回收，下一次派单后同一个调用就 ENOENT 了。
     * F-704 的兜底锚点自己就已经按「项目主工作区优先」挑过，命中任务工作树只是该项目的最后一格。
     */
    const promoted =
      explicitId === null && isTaskWorktreeRow(primary) ? mainWorkspaceRow(catalog, primary) : null
    const candidates = promoted === null ? [primary] : [promoted, primary]
    const aliasOf = (row) => workspaceAlias(row, row.id ?? workspaceId)
    const tried = []
    let chosen = null
    let sawMissing = false
    const unknownReasons = []
    for (const row of candidates) {
      const abs = joinWorkspacePath(row.path, path)
      const probe = await probeBoardFile(fsDeps, abs, row, path)
      tried.push({ row, abs, probe })
      if (probe.state === 'exists') {
        chosen = { row, abs }
        break
      }
      if (probe.state === 'missing') {sawMissing = true}
      else {unknownReasons.push(probe.reason)}
    }
    const openFailure = (error) => {
      const message = error instanceof Error ? error.message : String(error)
      return new Error(
        `fleet.openBoard: 打开失败——${message}（确认工作区里有 ${path}，没有就先新建一个 .fleet 文件）`
      )
    }
    /*
     * 真机缺陷（T-157）：`editor.open` 不抛错 ≠ 窗口切过去了——它只要求目标工作区被**当前窗口**列出。
     * 板子开在用户没在看的工作区里，命令却回 ok:true，看到的就是「点了没反应」。所以在把打开请求
     * 发出去之前，先把目标工作区切到前台。口径与 F-704 兜底链一致：
     * - 焦点就是目标 → 一次都不发，别白动用户窗口状态；
     * - 兜底链刚刚切过同一个工作区 → 不重复切，文案沿用它那句；
     * - 改锚（目标 ≠ 解析出的锚点）→ 必切，用户此刻多半还停在原锚点上，比不了焦点也切；
     * - 焦点无从得知 → 照切（切到已聚焦的工作区是幂等的），但文案不许冒「已切到前台」；
     * - 显式 args 指名**另一个项目**的工作区 → 不抢窗口（F-704 护栏：args 档命中不动窗口状态），
     *   但要把「没切」写进文案；项目关系判不出就按同项目一样切，不拿猜测当结论；
     * - storage 档不补读焦点（既有护栏：命中 storage 就不发 readContext），目标没搬走就不切；
     * - `workspace.open` 抛错 → 不中断，继续走 `editor.open`，文案点名「窗口没切」+ 原因。
     * 这条 workspace.open **只挂在这条显式命令里**，绝不挂到轮询 / 事件 / 钩子上。
     */
    async function bringToFront(targetId) {
      if (typeof targetId !== 'string' || targetId === '') {return ''}
      /** 兜底链刚切过它（那句文案已带在 anchorNote 里），不重复切、也不重复说。 */
      if (targetId === frontedBy) {return ''}
      const moved = targetId !== workspaceId
      if (!moved && anchorTier === 'storage') {return ''}
      /** 改锚时不必比焦点：锚点链早读过了（没读到就是真无从得知）。 */
      const focused = moved ? (focus ?? null) : await readFocus()
      if (focused === targetId) {return ''}
      const focusRow = focused === null ? null : rowById(catalog, focused)
      if (
        !moved &&
        anchorTier === 'args' &&
        certainlyOtherProject(rowById(catalog, targetId), focusRow)
      ) {
        return `显式指名的是另一个项目的工作区，没有动你的窗口（焦点在 ${workspaceAlias(focusRow, focused)}）——编辑器里没出现看板就去那一边看`
      }
      try {
        await call('workspace.open', { workspaceId: targetId })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return `切前台没成（${message}），窗口没切，仍按既有链尝试打开`
      }
      if (focused === null) {
        return '当前焦点无从得知，仍请求把目标工作区切到前台（切到已聚焦的工作区是幂等的）'
      }
      return `已把它切到前台（原先焦点在 ${workspaceAlias(focusRow, focused)}，这会动窗口状态，只在显式命令调用时发生）`
    }
    /*
     * F-704 存根：确认 missing 才建（`unknown` 到不了这里，所以远端宿主天然不建——跨机 fs 不可达，
     * 拿本机写文件冒充远端可达就是撒谎）。建完**再核验一次**，仍然不在就退回 `board_missing`，
     * 并把「插件替用户试过了、为什么没成」写进文案；建成功则记一条 board.stub_created 审计。
     */
    let stubNote = ''
    let stubFailure = ''
    if (chosen === null && sawMissing) {
      const target =
        tried.find((entry) => entry.probe.state === 'missing' && entry.abs !== null) ?? null
      if (target !== null) {
        const stub = await createBoardStub(fsDeps, target.abs)
        if (stub.outcome === 'failed') {
          stubFailure = stub.reason
        } else {
          const again = await probeBoardFile(fsDeps, target.abs, target.row, path)
          if (again.state === 'exists') {
            chosen = { row: target.row, abs: target.abs }
            if (stub.outcome === 'created') {
              await audit(BOARD_STUB_AUDIT_KIND, {
                workspaceId: target.row.id ?? workspaceId,
                workspace: aliasOf(target.row),
                anchor: anchorTier,
                path,
                abs: target.abs
              })
              stubNote =
                `插件已代建空入口文件 ${target.abs}（内容不被看板读取，只当 customEditor 的打开入口，` +
                `已记一条 ${BOARD_STUB_AUDIT_KIND} 审计）`
            }
          } else {
            stubFailure = `新建之后立刻再探测仍判为 ${again.state}`
          }
        }
      }
    }
    if (chosen === null) {
      if (sawMissing) {
        const listing = tried
          .map(
            ({ row, abs, probe }) =>
              `${abs ?? '(路径无从解析)'}（工作区 ${aliasOf(row)}${isTaskWorktreeRow(row) ? ' · 任务工作树' : ''}${
                probe.state === 'unknown' ? ` · 未核验：${probe.reason}` : ''
              }）`
          )
          .join('、')
        throw Object.assign(
          new Error(
            `fleet.openBoard: 看板入口文件确认不存在——已查找 ${listing}。${ 
              stubFailure === '' ? '' : `插件试着代建也没成：${stubFailure}。` 
              }${path} 在这些工作区都没有：新建一个 .fleet 入口（文件面板/看板「新建 → Fleet Board」，内容不被读取），或显式传 {path} 指向仓库里现成的 .fleet 文件（如 acceptance/board.fleet），` +
              `要换工作区就显式传 {workspaceId, path}`
          ),
          { code: 'board_missing' }
        )
      }
      // D76：无从判断 ≠ 失败。先把打开请求发给宿主（远端宿主的工作区照样能开），宿主接住了就回
      // 「未核验的成功」——上一单在这里无条件抛错，把每一次成功的远端切换报成报错。只有宿主自己
      // 拒绝时才抛（那种情况面板确实没切）。文案仍把「插件核验不了」写清楚，不许冒成已核验。
      const frontNote = await bringToFront(workspaceId)
      try {
        await call('editor.open', { workspaceId, path })
      } catch (error) {
        throw openFailure(error)
      }
      /** 兜底链自己那句切前台的账（anchorNote）也要进 note，显示层只看 note 就不丢这一步。 */
      const switchNote = frontNote === '' ? (anchorNote ?? '') : frontNote
      const note =
        `宿主已接手打开，插件无法核验文件是否存在（无从核验：${
          unknownReasons.join('；') || '插件侧没有可用的核验通道'
        }）${  switchNote === '' ? '' : `；${switchNote}`}`
      return {
        ok: true,
        unverified: true,
        command: FLEET_COMMANDS.openBoard,
        note,
        message:
          `已把打开请求发给宿主（工作区 ${aliasOf(primary)} · ${path}）：${note}。` +
          `这不是「确认文件不存在」，也不是已核验成功：编辑器里没出现看板就按上面的原因人工处理` +
          `（远端宿主的工作区本机 fs 看不见；也可显式传 {workspaceId, path}）`
      }
    }
    const targetId = chosen.row.id ?? workspaceId
    const frontNote = await bringToFront(targetId)
    try {
      await call('editor.open', { workspaceId: targetId, path })
    } catch (error) {
      throw openFailure(error)
    }
    const notes = []
    if (isTaskWorktreeRow(chosen.row)) {
      notes.push(
        `注意：这是任务工作树（${aliasOf(chosen.row)}），随任务回收即消失，不是项目主工作区`
      )
    }
    if (promoted !== null && chosen.row.id !== workspaceId) {
      notes.push(`焦点/存储锚点在任务工作树 ${aliasOf(primary)}，已按「项目主工作区优先」改锚`)
    }
    if (frontNote !== '') {notes.push(frontNote)}
    if (anchorNote !== null) {notes.push(anchorNote)}
    if (stubNote !== '') {notes.push(stubNote)}
    const projectName = typeof chosen.row.project === 'string' ? chosen.row.project.trim() : ''
    return {
      ok: true,
      command: FLEET_COMMANDS.openBoard,
      message: `已打开作战地图：${chosen.abs}（工作区 ${aliasOf(chosen.row)}${projectName === '' ? '' : ` · 项目 ${projectName}`}）${notes.length === 0 ? '' : `——${notes.join('；')}`}`
    }
  }

  /** 新建任务：带 title/prompt 直接走 fleet.createTask 同一实现；不带就给人话指引。 */
  async function newTask(args) {
    const params = typeof args === 'object' && args !== null ? args : {}
    const hasForm =
      typeof params.title === 'string' &&
      params.title.trim() !== '' &&
      typeof params.prompt === 'string' &&
      params.prompt.trim() !== ''
    if (!hasForm) {
      return {
        ok: true,
        command: FLEET_COMMANDS.newTask,
        message:
          '新建任务：在右栏 Fleet 面板或作战地图点「新建任务」填表；命令面传 {title, prompt} 可直接创建。'
      }
    }
    const created = await taskActions.createTask(params)
    return {
      ok: true,
      command: FLEET_COMMANDS.newTask,
      message: `已创建任务 ${created.taskId}（pending_approval，批准后由调度器派发）。`,
      taskId: created.taskId
    }
  }

  /** 回收提示（F-405）：单任务带 path，无参汇总。 */
  async function cleanupCommand(args) {
    const params = typeof args === 'object' && args !== null ? args : {}
    if (typeof params.taskId === 'string' && params.taskId !== '') {
      const detail = await cleanup.hintFor(params.taskId)
      if (detail === null) {
        return {
          ok: true,
          command: FLEET_COMMANDS.cleanup,
          message: `任务 ${params.taskId} 暂无回收提示（未结束或没有 worktree 线索）。`,
          path: null
        }
      }
      return { ok: true, command: FLEET_COMMANDS.cleanup, message: detail.hint, path: detail.path }
    }
    const listed = await cleanup.list()
    // F-758：盘上分账必须进消息——待回收数从 185 掉到 19 不是丢了记录，是那些目录早就不在了。
    const parts = []
    if (listed.gone > 0) {parts.push(`${listed.gone} 条记录的工作区已不在盘上`)}
    if (listed.unknown > 0) {parts.push(`${listed.unknown} 条无法核实`)}
    const ledger = parts.join('、')
    if (listed.count === 0) {
      const tally = ledger === '' ? '没有待回收的 worktree。' : `${ledger}——盘上没有待回收的目录。`
      return {
        ok: true,
        command: FLEET_COMMANDS.cleanup,
        message: tally,
        path: null
      }
    }
    return {
      ok: true,
      command: FLEET_COMMANDS.cleanup,
      message: `待回收 ${listed.count} 个${budgetNote(listed.scanned)}${ledger === '' ? '' : `；另有 ${ledger}`}：${previewTasks(listed.items, (item) => item.hint)}`,
      path: listed.items[0]?.path ?? null
    }
  }

  async function showRunning() {
    const snap = await observer.snapshot()
    const pulse = statusPulse(snap)
    const tasks = (Array.isArray(snap?.tasks) ? snap.tasks : []).filter(
      (task) => task?.lane === 'running'
    )
    const detail = tasks.length === 0 ? '没有运行中的任务' : previewTasks(tasks, describeTask)
    return {
      ok: true,
      command: FLEET_COMMANDS.showRunning,
      message: `${pulse.label}；${detail}`,
      used: pulse.used,
      cap: pulse.cap,
      running: tasks.length
    }
  }

  async function showAttention() {
    const snap = await observer.snapshot()
    const tasks = Array.isArray(snap?.tasks) ? snap.tasks : []
    const needs = tasks.filter((task) => task?.lane === 'needs_you')
    const review = tasks.filter((task) => task?.lane === 'review')
    const parts = []
    if (needs.length > 0) {parts.push(`需要你 ${previewTasks(needs, describeTask)}`)}
    if (review.length > 0) {parts.push(`待审 ${previewTasks(review, describeTask)}`)}
    return {
      ok: true,
      command: FLEET_COMMANDS.showAttention,
      message: parts.length === 0 ? '没有需要处理的任务（待审 0 · 需你 0）。' : parts.join('；'),
      needs: needs.length,
      review: review.length
    }
  }

  /** command id → handler（纯分发，供 fleet.command 请求面用）。 */
  const handlers = {
    [FLEET_COMMANDS.openBoard]: openBoard,
    [FLEET_COMMANDS.newTask]: newTask,
    [FLEET_COMMANDS.cleanup]: cleanupCommand,
    [FLEET_COMMANDS.showRunning]: () => showRunning(),
    [FLEET_COMMANDS.showAttention]: () => showAttention()
  }

  /**
   * fleet.command 请求入口（frame → worker）。未知命令直接抛错（frame 侧 catch 行内提示）。
   * @param {unknown} command @param {unknown} [args]
   */
  const run = async (command, args) => {
    const name = typeof command === 'string' ? command : ''
    const handler = handlers[name]
    if (!handler) {
      throw Object.assign(
        new Error(
          `fleet.command: 未知命令 "${name}"（已注册：${Object.keys(handlers).join('、')}）`
        ),
        { code: 'invalid_params' }
      )
    }
    assertCommandArgs(name, args)
    return handler(args)
  }

  /**
   * 把全部命令挂到 orca.commands.register（宿主面板路径）。handler 返回字符串 → Orca 原样
   * 展示 message；注册失败/无 API 静默跳过（fleet.command 请求面不受影响）。
   * @returns {number} 成功注册的条数
   */
  const register = () => {
    const registerFn = orca?.commands?.register
    if (typeof registerFn !== 'function') {return 0}
    let count = 0
    for (const name of Object.keys(handlers)) {
      try {
        registerFn(name, async (args) => {
          const result = await run(name, args)
          return result.message
        })
        count += 1
      } catch {
        // 单条注册失败不影响其余命令与 worker 启动。
      }
    }
    return count
  }

  return { run, register, handlers, commandIds: Object.freeze(Object.keys(handlers)) }
}
