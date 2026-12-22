/**
 * F-755 §1.1 / §1.2 —— 板面首帧三态与失败退避的落点（纯函数 + 极小状态机，板面只留调用点）。
 *
 * 三态判据写死在这里，不在 board.tsx 里堆：
 * - `loading` = 挂载后**还没有任何一次成功的快照**（既没成功过也没失败过）；
 * - `error` = 最近一次 `fleet.snapshot` **失败**且当前没有可用快照；手里有上一份快照时相位仍是
 *   `ready`，但错误条照样叠在顶部（一次失败不许把板面清空，也不许把「还在连」说成「连不上」）；
 * - `ready` = 至少成功过一次。只有这一档里 `tasks.length === 0` 才是真·空库，才许画空态横幅。
 *
 * 「有上一份快照」这件事不由本状态机判断：board.tsx 的 `snapshot` 变量本身就是唯一事实源，
 * 失败路径不写它，所以旧快照天然留在屏上。本状态机只管**说过什么**（提示条文案）与**能不能
 * 报数**（占位符 vs 真数），不复制一份「有没有数据」。
 *
 * 文案与侧栏（src/panel-mini.tsx）同口径：连接提示「正在连接 fleet worker…」、错误条
 * `快照拉取失败：<code>: <message>`。editor frame 不能 import `src/`，所以 `errorText` 是逐字复制，
 * 由 board-frame-phase.test.ts 拿 panel-mini 源码对拍——板面不许另造一套判据。
 *
 * 退避只做「失败后别永久卡死」：2s → 5s → 10s 封顶，成功即复位，dispose 清定时器。
 * 不是常驻轮询（没有 setInterval），取数仍旧只有 board.tsx 那一条 `refresh()`。
 *
 * 无状态闸（对齐 F-718 §2.3.2）：模块级只有 const / 冻结表，帧相位与重试计数一律由
 * `createFramePhase()` / `createSnapshotRetry()` 的闭包持有，board.tsx 是唯一持有者；不 import
 * `./board`、不碰 storage。
 */

export type FramePhase = 'loading' | 'error' | 'ready'

/** 与侧栏 panel-mini.tsx:274 同文案（真机上这两处必须长得一样，否则用户读到两套话）。 */
export const CONNECTING_LABEL = '正在连接 fleet worker…'
/** 与侧栏 panel-mini.tsx:196 同前缀。 */
export const SNAPSHOT_FAILURE_PREFIX = '快照拉取失败：'
/** loading / error 档的计数占位：必须与「真的是 0」可区分（0 是读数，– 是还没读数）。 */
export const COUNT_PLACEHOLDER = '–'
/** 失败退避序列（§1.2）：第 n 次失败后的等待，超出末项即封顶，不许无限翻倍。 */
export const RETRY_DELAYS_MS: readonly number[] = Object.freeze([2000, 5000, 10000])

/** 提示条的两副面孔：还没连上（连接中）与连不上（失败）。与相位分开判，见 buildFrameNotice。 */
export type FrameNotice = { kind: 'connecting' | 'failure'; text: string }

export type FramePhaseState = {
  phase(): FramePhase
  succeeded(): void
  failed(error: unknown): void
  /** 顶部提示条；`ready` 且没有失败时为 null（什么都不画）。 */
  notice(): FrameNotice | null
  /** 计数读数：只有 `ready` 档才许报真数，其余一律占位符。 */
  countText(value: string): string
  /** 空态横幅闸门：`ready` 且板面确实没有任务时才是真·空库。 */
  isEmptyLibrary(): boolean
}

/**
 * 帧相位状态机。`succeeded` 一旦为真就永久为真（成功过就是成功过），
 * `failure` 在成功那一帧清掉（§1.1「成功一帧即清错误条、清 loading」）。
 */
export function createFramePhase(): FramePhaseState {
  let succeeded = false
  let failure: string | null = null
  const phase = (): FramePhase => {
    if (succeeded) {return 'ready'}
    return failure === null ? 'loading' : 'error'
  }
  return {
    phase,
    succeeded: () => {
      succeeded = true
      failure = null
    },
    failed: (error: unknown) => {
      failure = `${SNAPSHOT_FAILURE_PREFIX}${errorText(error)}`
    },
    notice: () =>
      failure !== null
        ? { kind: 'failure', text: failure }
        : succeeded
          ? null
          : { kind: 'connecting', text: CONNECTING_LABEL },
    countText: (value: string) => (phase() === 'ready' ? value : COUNT_PLACEHOLDER),
    isEmptyLibrary: () => phase() === 'ready'
  }
}

/**
 * 失败文案：宿主错误带 code（`capability_denied` / `unknown_method` / `timeout`…）。
 *
 * **逐字复制**自 src/panel-mini.tsx:101-106（含注释首行）。editor frame 不能 import `src/`，
 * 对拍用例读 panel-mini 源码比正文——这里改一个字，侧栏与板面就读到两套错误口径。
 */
export function errorText(error: unknown): string {
  const code =
    typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined
  const message = error instanceof Error ? error.message : String(error)
  return typeof code === 'string' && code !== '' ? `${code}: ${message}` : message
}

/** 第 `attempt` 次失败（1 起算）之后该等多久；序列之外一律封顶在末项。 */
export function retryDelayMs(attempt: number): number {
  const last = RETRY_DELAYS_MS.length - 1
  const index = Number.isFinite(attempt)
    ? Math.max(0, Math.min(last, Math.trunc(attempt) - 1))
    : last
  return RETRY_DELAYS_MS[index] ?? 10000
}

export type SnapshotRetry = {
  /** 一次失败：按序列排下一次重拉（同一次失败只保留最新那条定时器，绝不叠加）。 */
  failed(): void
  /** 一次成功：复位退避档并清空定时器（回到「只有推送与域事件驱动」的常态）。 */
  succeeded(): void
  /** 卸载收口：与 debounceTimer 同一条清法，闭包里不留悬挂定时器。 */
  dispose(): void
  /** 下一次重拉的等待毫秒；null = 没有排着的重试。给测试与自检用，不参与渲染。 */
  pendingDelayMs(): number | null
}

/**
 * 退避重拉调度器。`refresh` 必须是 board.tsx 那条既有的 `refresh()`——本单不新增取数通道。
 * @param refresh 既有的快照取数入口
 */
export function createSnapshotRetry(refresh: () => void): SnapshotRetry {
  let attempt = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  let pending: number | null = null
  const clear = (): void => {
    if (timer === null) {return}
    clearTimeout(timer)
    timer = null
    pending = null
  }
  return {
    failed: () => {
      clear()
      attempt += 1
      pending = retryDelayMs(attempt)
      timer = setTimeout(() => {
        timer = null
        pending = null
        refresh()
      }, pending)
    },
    succeeded: () => {
      attempt = 0
      clear()
    },
    dispose: () => {
      attempt = 0
      clear()
    },
    pendingDelayMs: () => pending
  }
}

export const FRAME_NOTICE_TEST_IDS = Object.freeze({
  loading: 'frame-connecting',
  error: 'frame-error'
})

/**
 * 顶部提示条：`ready` 且无失败时返回**空片段**（append 上去等于什么都没画，board.tsx 因此
 * 不需要一条 if）。错误条排在 `loading` 之上：同一条位置，两种语气。
 * @param state 帧相位
 * @param doc 板面所在文档（frame 只有 document，没有别的 DOM 入口）
 */
export function buildFrameNotice(state: FramePhaseState, doc: Document): DocumentFragment {
  const fragment = doc.createDocumentFragment()
  const notice = state.notice()
  if (notice === null) {return fragment}
  // 语气由「这条提示是什么」决定，不由相位决定：ready 档也可能挂着错误条（手里有旧快照）。
  const isError = notice.kind === 'failure'
  const box = doc.createElement('div')
  box.className = isError ? 'frame-notice is-error' : 'frame-notice is-loading'
  box.setAttribute(
    'data-testid',
    isError ? FRAME_NOTICE_TEST_IDS.error : FRAME_NOTICE_TEST_IDS.loading
  )
  box.textContent = notice.text
  fragment.appendChild(box)
  return fragment
}
