// Bound phone snapshots: replaying the full 50k-row buffer across IPC/headless emulation is expensive.
export const MOBILE_SUBSCRIBE_SCROLLBACK_ROWS = 1000
export const MOBILE_SNAPSHOT_BYTE_BUDGET = 512 * 1024

export { MOVED_PANE_SUBSCRIBE_SCROLLBACK_ROWS } from '#shared/terminal/replay/terminal-scrollback-policy'
