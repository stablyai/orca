// #5232: wait for slow daemon startup to avoid local PTYs lost on quit; this cap only breaks deadlocks.
export const LOCAL_PTY_STARTUP_FAIL_OPEN_TIMEOUT_MS = 60_000
