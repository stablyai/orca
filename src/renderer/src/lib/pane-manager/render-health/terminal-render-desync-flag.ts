/** Opt-in Cmd/Ctrl+click samples divergence for 10s; add Shift for immediate capture without detection/recovery. Enable through localStorage or the live hidden-experimental toggle. */
export const RENDER_DESYNC_SENTINEL_FLAG = 'orca:render-desync-sentinel'

export function readRenderDesyncSentinelFlag(): boolean {
  try {
    return globalThis.localStorage?.getItem(RENDER_DESYNC_SENTINEL_FLAG) === '1'
  } catch {
    return false
  }
}
