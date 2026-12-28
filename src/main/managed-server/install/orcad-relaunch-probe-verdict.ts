import type { RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'

/** Seconds a lock with no endpoint metadata must have stood: a live orcad starting up publishes well within it. */
export const ORCAD_UNPUBLISHED_LOCK_MIN_AGE_SECONDS = 30

/** The data-root probe's known answers; the guard maps anything else to OTHER before it reaches stdout. */
export const ORCAD_PROBE_ANSWERS = 'CLEAN | REFUSED | MISSING_SOCK | BAD_META | BUSY | UNKNOWN'

/**
 * Case arms that set `orcad_local_reboot=1` when the data-root probe proves a slot whose PID marker
 * names another boot or PID namespace has no live owner. Any other answer keeps the guard closed.
 * MISSING_SOCK and BAD_META are what an orcad killed mid-start or mid-stop leaves (orcad.lock with
 * no or stale endpoint metadata). Like REFUSED they need that lock's holder proven dead, and the
 * lock must name its PID namespace so the holder is never looked up in ours by PID alone.
 */
export function posixRelaunchProbeVerdictCases(
  host: RemoteHostPlatform,
  fileMtimeExpr: (varName: string) => string
): string {
  const lockHolderDead = 'orcad_path_is_local "$orcad_inst_lock" && orcad_inst_lock_dead'
  const oldLock =
    `orcad_bm_mt=$(${fileMtimeExpr('orcad_inst_lock')}) && case "$orcad_bm_mt" in [0-9]*) ` +
    `[ "$(($(date +%s) - orcad_bm_mt))" -gt ${ORCAD_UNPUBLISHED_LOCK_MIN_AGE_SECONDS} ] ;; *) false ;; esac`
  // REFUSED also passes with no orcad.lock; the others need a named, dead holder (and BAD_META an old lock).
  const linuxOnly =
    host.os === 'darwin'
      ? ''
      : 'REFUSED | MISSING_SOCK | BAD_META) [ "$orcad_is_local_fs" = 1 ] && [ "$orcad_data_root_owned" = 1 ] && ' +
        `if [ -e "$orcad_inst_lock" ]; then ${lockHolderDead} && { [ "$orcad_ns_probe" = REFUSED ] || { [ -n "$(orcad_jstr linuxPidNs "$orcad_inst_lock")" ] && ` +
        `{ [ "$orcad_ns_probe" = MISSING_SOCK ] || { ${oldLock}; }; }; }; }; else [ "$orcad_ns_probe" = REFUSED ]; fi && orcad_local_reboot=1 ;; `
  const clean =
    'CLEAN) [ "$orcad_data_root_owned" = 1 ] && { orcad_rfile_ready || { [ "$orcad_flk" = flock ] && [ "$orcad_is_local_fs" = 1 ] && [ -n "$orcad_lboot" ] && [ "${orcad_pb%:*}" = "${orcad_lboot%:*}" ] && { [ "$orcad_pb_st" = pre:flock ] || case "$orcad_pm_mt" in [0-9]*) [ "$(($(date +%s) - orcad_pm_mt))" -ge 300 ] ;; *) false ;; esac; }; }; } && orcad_local_reboot=1 ;;'
  return `${linuxOnly}${clean}`
}
