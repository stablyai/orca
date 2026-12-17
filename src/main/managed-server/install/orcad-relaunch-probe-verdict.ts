import type { RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'

/**
 * Case arms that set `orcad_local_reboot=1` when the data-root probe proves a slot whose PID marker
 * names another boot or PID namespace has no live owner. Any other answer keeps the guard closed.
 * MISSING_SOCK and BAD_META are what an orcad killed mid-start or mid-stop leaves (orcad.lock with
 * no or stale endpoint metadata); like REFUSED they need that orcad.lock's holder proven dead.
 */
export function posixRelaunchProbeVerdictCases(host: RemoteHostPlatform): string {
  const ownedLocal = '[ "$orcad_is_local_fs" = 1 ] && [ "$orcad_data_root_owned" = 1 ]'
  const lockHolderDead = 'orcad_path_is_local "$orcad_inst_lock" && orcad_inst_lock_dead'
  const linuxOnly =
    host.os === 'darwin'
      ? ''
      : `REFUSED) ${ownedLocal} && { [ ! -e "$orcad_inst_lock" ] || { ${lockHolderDead}; }; } && orcad_local_reboot=1 ;; ` +
        `MISSING_SOCK | BAD_META) ${ownedLocal} && [ -e "$orcad_inst_lock" ] && ${lockHolderDead} && orcad_local_reboot=1 ;; `
  const clean =
    'CLEAN) [ "$orcad_data_root_owned" = 1 ] && { orcad_rfile_ready || { [ "$orcad_flk" = flock ] && [ "$orcad_is_local_fs" = 1 ] && [ -n "$orcad_lboot" ] && [ "${orcad_pb%:*}" = "${orcad_lboot%:*}" ] && { [ "$orcad_pb_st" = pre:flock ] || case "$orcad_pm_mt" in [0-9]*) [ "$(($(date +%s) - orcad_pm_mt))" -ge 300 ] ;; *) false ;; esac; }; }; } && orcad_local_reboot=1 ;;'
  return `${linuxOnly}${clean}`
}
