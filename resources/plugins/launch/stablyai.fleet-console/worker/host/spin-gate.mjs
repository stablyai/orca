/**
 * F-747 §2.2：空转判死的**第二把闸**——零依赖的纯函数叶子（本文件不 import 任何东西：
 * 不碰 fs、不碰 clock、不碰闭包态，入参是普通值，所以判据能脱离真机与假时钟直接测）。
 *
 * 它只管一件事：凑满 `EMPTY_SPIN_TICK_THRESHOLD` 那一刻，转录文件有没有「新鲜的落笔证据」。
 * 有 → 本 tick 不报（**推迟**）；没有 → 照报。调用点在 `orca-runner.mjs` 的 `pollEmptySpins`，
 * 落在 F-735 `growing` 否决**之后**；`ticks` 的账仍由调用方那份 `silenceByTask` 记，叶子不碰。
 */

/** 探针取不到的格子一律 null：0 会被读成「空转录」，那是反向的判死证据。 */
export const BLANK_PROBE = { path: null, bytes: null, mtimeMs: null }

/**
 * F-747 §2.1：新鲜度窗口。判据不是「4 分钟感觉挺长」，而是评审侧现读的**真机转录相邻写入间隔**
 * （174 份转录 / 43434 个间隔，按 gap 两端的事件类型分类）：唯一「进程真在干活却没落笔」的形状是
 * tool_use→tool_result 那一段，n=11965、中位 0.7s、p99 25.1s、**max 300.9s**（T-110 sess 29f7676b）。
 * 取 300.9×1.6≈480s，余量构造与 brief §1.1 的 158×1.5 同源。
 *
 * WHY 不用 240_000（brief 原定值）：它比上面那个实测上界还短约 20%，恰好放过本闸要拦的那一类误杀
 * （≥240s 的 silent_tool 有 1 个，≥360s 才归零）。
 *
 * 明写的残留风险：model_latency 那类最大 553.6s 超出本窗，**刻意不放宽**——模型九分钟不回话本身
 * 就是该收口的停滞，不是「在干活」。这是取舍，不是没看见。
 *
 * 传 `graceMs: 0` 即退化成「没有第二把闸」，所以这个数是真承重的判据而不是装饰。
 */
export const EMPTY_SPIN_MTIME_GRACE_MS = 480_000

/**
 * 尾部一条 JSON 行算不算「这一轮吐了东西」（D84 空转 tick 计数的原子判据）。
 * 搬出依据是 F-747 §3.2 的「只依赖入参的判定分支」——`orca-runner.mjs` 只剩 1 行余量。
 * @param {string} line
 */
export function isJsonEventLine(line) {
  const trimmed = line.trim()
  if (!trimmed.startsWith('{')) {return false}
  try {
    const parsed = JSON.parse(trimmed)
    return parsed !== null && typeof parsed === 'object'
  } catch {
    // 折行/截断的行按「不是事件行」处理（与 parseHeadlessTerminalLines 的噪声口径一致）。
    return false
  }
}

/**
 * 第二把闸的判据：只看 `mtimeMs` 这一个数，**不按 `status` 分派**。
 *
 * WHY 不按状态名：`unverifiable` 底下有两种形状——`no_previous_sample`（worker 刚重启、没有
 * 字节基线但文件在写，mtime 是**真数**）与探针失败（mtime 是 `null`）。按状态名分派会把前者误杀。
 *
 * WHY 无证据一律照报：探针拿不出证据时它就没有否决权，不许用它把收口无限拖住（F-735 同源的纪律）。
 *
 * @param {{ transcript?: { mtimeMs?: unknown }, nowMs?: number, graceMs?: number }} [options]
 *   `nowMs` 由调用方取时钟后传入（叶子不读时钟，时间才测得动）。
 * @returns {{ defer: boolean, resetTicks: boolean, reason: 'mtime_fresh'|'mtime_stale'|'no_mtime_evidence' }}
 *   `defer` 与 `resetTicks` 是**两件事**：推迟不等于取消，本闸永不清零 ticks（清零会让一条永远
 *   新鲜的转录把死任务永久挂在 running）。真正兜住这类任务的是调度器墙钟，故不再另设上限。
 */
export function decideSpinMtimeGrace({
  transcript,
  nowMs,
  graceMs = EMPTY_SPIN_MTIME_GRACE_MS
} = {}) {
  const report = (reason) => ({ defer: false, resetTicks: false, reason })
  const mtimeMs = transcript?.mtimeMs
  if (!Number.isFinite(mtimeMs)) {return report('no_mtime_evidence')}
  if (nowMs - mtimeMs < graceMs) {return { defer: true, resetTicks: false, reason: 'mtime_fresh' }}
  return report('mtime_stale')
}
