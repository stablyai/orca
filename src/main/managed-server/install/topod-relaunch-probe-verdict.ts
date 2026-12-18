import type { RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'

/** Seconds a lock with no endpoint metadata must have stood: a live topod starting up publishes well within it. */
export const TOPOD_UNPUBLISHED_LOCK_MIN_AGE_SECONDS = 30

/** The data-root probe's known answers; the guard maps anything else to OTHER before it reaches stdout. */
export const TOPOD_PROBE_ANSWERS = 'CLEAN | REFUSED | MISSING_SOCK | BAD_META | BUSY | UNKNOWN'

/**
 * Case arms that set `topod_local_reboot=1` when the data-root probe proves a slot whose PID marker
 * names another boot or PID namespace has no live owner. Any other answer keeps the guard closed.
 * MISSING_SOCK and BAD_META are what an topod killed mid-start or mid-stop leaves (topod.lock with
 * no or stale endpoint metadata). Like REFUSED they need that lock's holder proven dead, and the
 * lock must name its PID namespace so the holder is never looked up in ours by PID alone.
 */
export function posixRelaunchProbeVerdictCases(
  host: RemoteHostPlatform,
  fileMtimeExpr: (varName: string) => string
): string {
  const lockHolderDead = 'topod_path_is_local "$topod_inst_lock" && topod_inst_lock_dead'
  const oldLock =
    `topod_bm_mt=$(${fileMtimeExpr('topod_inst_lock')}) && case "$topod_bm_mt" in [0-9]*) ` +
    `[ "$(($(date +%s) - topod_bm_mt))" -gt ${TOPOD_UNPUBLISHED_LOCK_MIN_AGE_SECONDS} ] ;; *) false ;; esac`
  // REFUSED also passes with no topod.lock; the others need a named, dead holder (and BAD_META an old lock).
  const linuxOnly =
    host.os === 'darwin'
      ? ''
      : 'REFUSED | MISSING_SOCK | BAD_META) [ "$topod_is_local_fs" = 1 ] && [ "$topod_data_root_owned" = 1 ] && ' +
        `if [ -e "$topod_inst_lock" ]; then ${lockHolderDead} && { [ "$topod_ns_probe" = REFUSED ] || { [ -n "$(topod_jstr linuxPidNs "$topod_inst_lock")" ] && ` +
        `{ [ "$topod_ns_probe" = MISSING_SOCK ] || { ${oldLock}; }; }; }; }; else [ "$topod_ns_probe" = REFUSED ]; fi && topod_local_reboot=1 ;; `
  const clean =
    'CLEAN) [ "$topod_data_root_owned" = 1 ] && { topod_rfile_ready || { [ "$topod_flk" = flock ] && [ "$topod_is_local_fs" = 1 ] && [ -n "$topod_lboot" ] && [ "${topod_pb%:*}" = "${topod_lboot%:*}" ] && { [ "$topod_pb_st" = pre:flock ] || case "$topod_pm_mt" in [0-9]*) [ "$(($(date +%s) - topod_pm_mt))" -ge 300 ] ;; *) false ;; esac; }; }; } && topod_local_reboot=1 ;;'
  return `${linuxOnly}${clean}`
}
