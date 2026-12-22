/**
 * Fleet 右栏迷你面板（F-504）—— components 面板（orca-plugin.json → contributes.panels.fleet-mini，
 * `"ui": "components"`）：不开作战地图也能看到队列 / 待审 / 需要你和前若干条任务。
 *
 * ── 真机约束（orca 1.4.295，源码证据）──
 * 1. components 面板入口是**模块**而非网页：Orca 把模块返回的组件树用自家控件绘制，页面自带
 *    `orca` 的 import map（src/main/plugins/panels/frame-serving 的模块解析 +
 *    plugin-declarative-host-document.ts 生成的 host 页），所以这里可以直接 `from 'orca'`；
 *    custom editor 没有这张 map（editor/board.tsx 文件头第 2 条），两边写法刻意不同。
 * 2. JSX 由 sucrase 固定 `jsxRuntime: 'automatic'` / `jsxImportSource: 'orca'`
 *    （src/main/plugins/source-loading/plugin-source-sucrase-transform.ts:35-36）→ 只用目录里的
 *    组件（.orca/types/orca/index.d.ts），不能出现 `<div>` 这类原生标签（IntrinsicElements = {}）。
 * 3. **`whenHidden: "keep"` 对 components 面板无效**：Orca 只给 html 面板保留页面，components
 *    面板隐藏即关，声明 keep 会额外吃一条 manifest 告警
 *    （src/shared/plugins/manifest/plugin-panel-when-hidden.ts:6-15「whenHidden "keep" applies only
 *    to html panels」）。所以 manifest 里**不写** whenHidden，保活改由两条真实生效的机制承担：
 *    - `contributes.statusBarItems` 让宿主在插件启用期间常驻 worker
 *      （src/shared/plugins/workers/plugin-host-api-status-bar.ts:17-25 的 statusBar.update 文档：
 *      “A plugin with `main` and status bar items has its worker started when it is enabled and
 *      kept running while it stays enabled”）——这也是 F-505 的「顺带保活 worker」；
 *    - 面板重新可见时 setup() 立刻 `plugin.request('fleet.snapshot')` 拉全量（worker 起不来时
 *      request 本身会把 worker 唤起来，见 orca-host.d.ts 的 plugin.request 说明）。
 *    面板没有只存在于内存的状态（选中项除外，重开即回到概览），所以关掉页面不丢东西。
 * 4. 订阅返回的是 Disposable **对象**（Object.freeze({dispose})，
 *    src/shared/plugins/frames/plugin-panel-shell.ts:115），取消时兼容对象 / 函数两种形状。
 *
 * 数据流（shared/fleet-protocol.mjs 契约）：
 * - mount/setup → `plugin.request(REQUESTS.snapshot)` 拉全量；
 * - `plugin.on(EVENTS.state)` 收 worker 推送（observer 每轮 poll 全量替换）；两条路都只在**内容**
 *   变化时才写 atom（判据见 digestOf / applySnapshot——revision 不能当判据：emit 每轮无条件 +1，
 *   snapshot 返回当前值却不自增），否则每 10s 空转重绘一次；
 * - `on('agent.status.changed')` 防抖 500ms 再拉一次（agent 事件到任务状态的映射在 scheduler 里，
 *   面板不自己猜状态）；
 * - 计数 / 名额 / 行序 / 文案全在 src/mini-projection.mjs（与 editor/board-projection.mjs 同口径，
 *   纯函数、有硬编码期望值的回归测试）。
 */
import {
  Badge,
  Button,
  Heading,
  List,
  ListItem,
  Progress,
  Row,
  Stack,
  Text,
  atom,
  on,
  plugin,
  read,
  set,
  ui,
  type Disposable,
  type PanelContext
} from 'orca'
import { EVENTS, REQUESTS } from '../shared/fleet-protocol.mjs'
import { MINI_TASK_LIMIT, miniView } from './mini-projection.mjs'

/** 订阅返回 Disposable 对象（真机）或取消函数（测试 stub）。 */
type Unsubscribe = { dispose(): void } | (() => void)
type PluginEventName = Parameters<typeof plugin.on>[0]
type FrameEventName = Parameters<typeof on>[0]

/** 最近一次快照（worker 推什么存什么，面板不本地改状态）。 */
const snapshot = atom<FleetSnapshot | null>(null)
/** 拉取失败 / worker 未就绪的提示；成功一帧就清掉。 */
const notice = atom<string | null>(null)
/** 首帧是否已经回过（区分「连接中」和「真的没有任务」）。 */
const ready = atom(false)
/** agent.status.changed 的防抖定时器（面板关掉时随 subscriptions 一起清）。 */
let agentTimer: ReturnType<typeof setTimeout> | null = null
const AGENT_DEBOUNCE_MS = 500

/** 兼容两种 dispose 形状。 */
function unsubscribe(subscription: Unsubscribe | undefined): void {
  if (!subscription) {return}
  if (typeof subscription === 'function') {
    subscription()
  } else {
    subscription.dispose()
  }
}

/**
 * 桥返回的是 JSON，字段一律按缺省容忍（worker 版本落后 / 老快照没有 events、globalCap）。
 * @param value plugin.request 的原始输出
 */
function asSnapshot(value: unknown): FleetSnapshot {
  const raw = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}
  const tasks = Array.isArray(raw.tasks) ? (raw.tasks as FleetTaskView[]) : []
  const projects = Array.isArray(raw.projects) ? (raw.projects as FleetSnapshot['projects']) : []
  return {
    revision: typeof raw.revision === 'number' ? raw.revision : 0,
    tasks,
    projects,
    globalCap: typeof raw.globalCap === 'number' ? raw.globalCap : undefined
  }
}

/** 失败文案：宿主错误带 code（`capability_denied` / `unknown_method` / `timeout`…）。 */
function errorText(error: unknown): string {
  const code =
    typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined
  const message = error instanceof Error ? error.message : String(error)
  return typeof code === 'string' && code !== '' ? `${code}: ${message}` : message
}

/** 提示行只在值真的变化时写（同值 set 也会让整棵组件树重绘）。 */
function writeNotice(value: string | null): void {
  if (read(notice) !== value) {set(notice, value)}
}

/** 首帧标记同上。 */
function writeReady(value: boolean): void {
  if (read(ready) !== value) {set(ready, value)}
}

/**
 * 上一帧的内容摘要。atom 只有 applySnapshot 一个写者，所以它和 snapshot 的值永远同步；
 * 面板重新求值模块（真机重载 / 测试 freshPanel）时一起回到「没帧」状态。
 */
let snapshotDigest: string | null = null

/**
 * 快照内容摘要：只拼**面板真的渲染到的字段**（`mini-projection.mjs` 的输入全集）。
 * - 排除 `revision`：worker 两条路语义不同（`worker/observer/observer.mjs:1288-1290` 的 emit 每轮
 *   无条件 +1，1474-1487 的 snapshot 返回当前值不自增），「同 revision」不等于「同内容」。
 * - 排除 events / lastEvent / usage / review / needsYou / startedAt / timeoutSec / dependsOn：miniView
 *   一个都不读，改它们不会让右栏少画或多画一个字——每任务 ≤20 条、每条 ≤512 字符的事件文本正是
 *   整包 `JSON.stringify` 最贵的那一块（155 条任务 ≈ MB 级字符串，每帧要比两份）。
 * - 代价：每帧一次 O(任务数) 字符串拼接（155 条 ≈ 1.5k 个短字段），push 10s 一次、
 *   agent 事件密集时拉取 ≥500ms 一次，量级远低于一次 miniView 重算。
 * 分隔符用 0x00/0x01/0x02：标题 / 分支 / ISO 时间里不会出现，字段值拼接不会互相伪装。
 * **mini-projection 增读字段时要同步这里**，否则改了那一列却不再重绘。
 * @param {FleetSnapshot} value
 */
function digestOf(value: FleetSnapshot): string {
  const tasks = value.tasks
    .map((task) =>
      [
        task?.id,
        task?.title,
        task?.status,
        task?.lane,
        task?.elapsedMs,
        task?.updatedAt,
        task?.unseen,
        task?.paneKey,
        task?.branch,
        task?.worktreeName
      ].join('\u0000')
    )
    .join('\u0001')
  const projects = value.projects
    .map((project) =>
      [
        project?.id,
        project?.name,
        project?.active,
        project?.limit,
        project?.activeIncludingQueued
      ].join('\u0000')
    )
    .join('\u0001')
  return `${projects}\u0002${String(value.globalCap)}\u0002${tasks}`
}

/**
 * 整包替换快照，但内容没变时不动 atom：跳过的那一帧与 atom 里那份渲染结果逐字相同
 * （计数 / 名额 / 徽标 / 行 / 回收提示全部由 miniView 从同一份 tasks + projects + globalCap 派生），
 * 再 set 一个新对象只会让整棵树白重绘一次（这就是「侧栏数据一直跳」的另一半）。
 * 跳过时 atom 里留的是旧对象的 `revision`——`FleetMini` 只渲染 counts / capacity / badge / rows /
 * rest / cleanup，`miniView` 虽然带 `revision` 但没有任何一处读它，所以停在旧值不影响渲染。
 * @param {FleetSnapshot} next
 */
function applySnapshot(next: FleetSnapshot): void {
  const digest = digestOf(next)
  const unchanged = digest === snapshotDigest
  if (!unchanged) {
    snapshotDigest = digest
    set(snapshot, next)
  }
}

/** 向 worker 拉一次全量快照；失败只写提示，不抛出（面板不能因一次刷新挂掉）。 */
async function refresh(context?: { signal?: AbortSignal }): Promise<void> {
  try {
    const next = asSnapshot(
      await plugin.request(REQUESTS.snapshot, {}, { signal: context?.signal })
    )
    applySnapshot(next)
    writeNotice(null)
    writeReady(true)
  } catch (error) {
    if (context?.signal?.aborted) {return}
    writeNotice(`快照拉取失败：${errorText(error)}`)
  }
}

/** 防抖重拉：agent 事件密集时最多每 500ms 问一次 worker。 */
function scheduleRefresh(): void {
  if (agentTimer !== null) {clearTimeout(agentTimer)}
  agentTimer = setTimeout(() => {
    agentTimer = null
    void refresh()
  }, AGENT_DEBOUNCE_MS)
}

/**
 * 面板生命周期（Orca 在首次渲染前调用一次；ctx.subscriptions 随面板关闭/重载 dispose）。
 * 返回的清理函数与 subscriptions 等效，两条路都清得干净（真机两种都支持）。
 */
export function setup(ctx: PanelContext): () => void {
  const subscriptions: Unsubscribe[] = [
    plugin.on(EVENTS.state as PluginEventName, (payload) => {
      // `asSnapshot` 是按白名单重建对象的，顶层 `truncated` 会被它丢掉，所以判据必须读原始 payload。
      // 带这个标记的帧是 worker 为塞进 256KiB 裁过的**局部视图**（非活动任务先被丢，极端时整列裁空），
      // 写进 atom 就是侧栏跟着清空——与编辑器板面同一处跳闪。只当重拉信号；ready 照常置，worker 活着。
      const frame = payload as { truncated?: unknown } | null
      if (frame && frame.truncated === true) {
        writeReady(true)
        scheduleRefresh()
        return
      }
      applySnapshot(asSnapshot(payload))
      writeReady(true)
      writeNotice(null)
    }),
    on('agent.status.changed' as FrameEventName, () => scheduleRefresh())
  ]
  // subscriptions 要 Disposable 对象；测试 stub 返回取消函数，这里统一包一层（真机形状不变）。
  ctx.subscriptions.push(
    ...subscriptions.map((subscription) =>
      typeof subscription === 'function' ? { dispose: subscription } : subscription
    )
  )
  void refresh(ctx)
  return () => {
    subscriptions.forEach(unsubscribe)
    if (agentTimer !== null) {
      clearTimeout(agentTimer)
      agentTimer = null
    }
  }
}

/** 行副标题：状态 · 时长 ·（分支）·（未读）。worker 来的文本一律当纯文本传给组件，不拼 HTML。 */
function rowDescription(row: ReturnType<typeof miniView>['rows'][number]): string {
  const parts = [row.label, row.elapsed]
  if (row.branch) {parts.push(row.branch)}
  if (row.unseen) {parts.push('未读')}
  return parts.filter((part) => part !== '' && part !== undefined).join(' · ')
}

export default function FleetMini() {
  const view = miniView(read(snapshot), { limit: MINI_TASK_LIMIT })
  const message = read(notice)
  const filled = read(ready)
  const meterValue =
    view.capacity.cap > 0 ? Math.round((100 * view.capacity.used) / view.capacity.cap) : 0
  return (
    <Stack gap="md">
      <Row justify="between">
        <Heading>Fleet</Heading>
        <Badge tone={view.badge.tone}>{view.badge.text}</Badge>
      </Row>

      {message ? (
        <Text tone="danger" size="xs">
          {message}
        </Text>
      ) : null}
      {filled ? null : (
        <Text muted size="xs">
          正在连接 fleet worker…
        </Text>
      )}

      <Row gap="xs" wrap>
        <Badge tone="warning">需要你 {view.counts.needs_you}</Badge>
        <Badge tone="warning">待审 {view.counts.review}</Badge>
        <Badge tone="accent">运行中 {view.counts.running}</Badge>
        <Badge tone="neutral">排队 {view.counts.queued}</Badge>
      </Row>

      {ui.has('Progress') ? <Progress label="并发名额" labelHidden value={meterValue} /> : null}
      <Text muted size="xs">
        {view.capacity.label}
        {view.capacity.capSource === 'global' ? '（受全局上限约束）' : ''}
      </Text>

      {view.rows.length === 0 ? (
        <Text muted size="xs">
          {filled ? '队列是空的：命令面板「Fleet: 新建任务」开一条。' : '等待首批任务…'}
        </Text>
      ) : (
        <List label="最需要关注的任务">
          {view.rows.map((row) => (
            <ListItem
              key={row.id}
              title={`${row.id} ${row.title}`}
              description={rowDescription(row)}
              onPress={row.paneKey ? () => void focusTask(row.id) : undefined}
            />
          ))}
        </List>
      )}
      {view.rest > 0 ? (
        <Text muted size="xs">
          另有 {view.rest} 条，见作战地图
        </Text>
      ) : null}

      {/* F-758：面板只有库里的线索、没有路径，报不出盘上实存数——这里只说「有记录」，
          「待回收 N 个」由点「回收提示」后 worker 的 fleet.cleanup 消息给（fs.stat 三分账）。 */}
      {view.cleanup.count > 0 ? (
        <Text tone="warning" size="xs">
          有已结束任务留下了 worktree 记录，盘上还剩几个点「回收提示」查
        </Text>
      ) : null}

      <Row gap="xs">
        <Button variant="solid" icon="activity" onPress={() => void runCommand('fleet.openBoard')}>
          打开作战地图
        </Button>
        {view.cleanup.count > 0 ? (
          <Button variant="ghost" icon="warning" onPress={() => void runCommand('fleet.cleanup')}>
            回收提示
          </Button>
        ) : null}
      </Row>
    </Stack>
  )
}

/** 聚焦任务终端（F-503 的 action 'focus'）；失败写进提示行，不打断面板。 */
async function focusTask(taskId: string): Promise<void> {
  try {
    await plugin.request(REQUESTS.action, { action: 'focus', taskId })
  } catch (error) {
    writeNotice(`聚焦终端失败：${errorText(error)}`)
  }
}

/**
 * 让 worker 跑一条已声明命令（面板没有 commands API：`editor.open` / `commands.run` 都是
 * worker-only host call，见 orca-host.d.ts 的 surfaces 标注），走 fleet.command 请求复用
 * F-506 的同一份 handler。成功时宿主自己会弹通知/切页，这里只兜失败。
 */
async function runCommand(command: string): Promise<void> {
  try {
    await plugin.request(REQUESTS.command, { command })
  } catch (error) {
    writeNotice(`${command} 执行失败：${errorText(error)}`)
  }
}
