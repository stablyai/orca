// POSIX shell command builders for the stable managed-orcad SSH_AUTH_SOCK symlink (#47388).
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { quotePosixShell } from '#shared/shell/launch/shell-argument-quoting'
import {
  isWindowsRemoteHost,
  type RemoteHostPlatform
} from '../../../ssh/remote-host/ssh-remote-platform'

// Below macOS sun_path (104 bytes) and Linux sun_path (108 bytes) so connect(2) never fails with ENAMETOOLONG.
export const ORCAD_SSH_AUTH_SOCK_MAX_BYTES = 96
export const ORCA_SSH_AUTH_SOCK_DEFERRED_MARKER = 'ORCA_SSH_AUTH_SOCK_DEFERRED'
export const ORCA_SSH_AUTH_SOCK_UNAVAILABLE_MARKER = 'ORCA_SSH_AUTH_SOCK_UNAVAILABLE'
export const ORCA_SSH_AUTH_SOCK_NEEDS_REFRESH_MARKER = 'ORCA_SSH_AUTH_SOCK_NEEDS_REFRESH'
export const ORCA_SSH_AUTH_PREPARE_MARKER = 'ORCA_SSH_AUTH_PREPARE:'

// Stable per-desktop-process salt; combined with each SSH target's id so distinct targets never share ownership.
const PROCESS_SSH_AUTH_OWNER_SALT = randomUUID()
let nextSshAuthOwnerSeq = 0

export type PreparedLaunchSshAuthSock =
  | { kind: 'reuse'; sockPath: string; scriptPath: string }
  | { kind: 'iso'; sockPath: string; nonce: string; scriptPath: string }

export function allocOrcadSshAuthOwnerSeq(): number {
  return ++nextSshAuthOwnerSeq
}

/** Returns an owner ID stable across reconnects of one logical SSH target and distinct across independent targets. */
export function orcadSshAuthOwnerId(targetId?: string): string {
  const scope = targetId?.trim() || 'default'
  return createHash('sha256')
    .update(`${PROCESS_SSH_AUTH_OWNER_SALT}:${scope}`)
    .digest('hex')
    .slice(0, 16)
}

function userDataDirHash(userDataDir: string): string {
  const normalizedDataDir = userDataDir.replace(/\/+$/, '') || '/'
  return createHash('sha256').update(normalizedDataDir).digest('hex').slice(0, 12)
}

/** Deterministic default symlink filename scoped to a remote userDataDir. */
export function orcadSshAuthSockFilename(userDataDir: string): string {
  return `a-${userDataDirHash(userDataDir)}.sock`
}

const POSIX_ACQUIRE_SOCK_LOCK = [
  '_ald="$_as.lock"; _aof="owner.$$"; _alk=0; _ali=0; _ale=0;',
  'while [ "$_ali" -lt 25 ]; do',
  'if mkdir "$_ald" 2>/dev/null; then',
  'if touch "$_ald/$_aof" 2>/dev/null && [ "$(ls -1 "$_ald" 2>/dev/null | grep -c "^owner\\.")" -eq 1 ] && [ -e "$_ald/$_aof" ]; then _alk=1; break; fi;',
  'rm -f "$_ald/$_aof" 2>/dev/null || :; rmdir "$_ald" 2>/dev/null || :;',
  'else _asn=0;',
  'for _aon in "$_ald"/owner.*; do [ -e "$_aon" ] || continue; _asn=1; _ale=0; _alp=${_aon##*.};',
  'case "$_alp" in ""|*[!0-9]*) rm -f "$_aon" 2>/dev/null || :; rmdir "$_ald" 2>/dev/null || :;; *) if ! kill -0 "$_alp" 2>/dev/null; then rm -f "$_aon" 2>/dev/null || :; rmdir "$_ald" 2>/dev/null || :; fi;; esac;',
  'done;',
  'if [ "$_asn" -eq 0 ] && [ -d "$_ald" ]; then _ale=$((_ale+1)); if [ "$_ale" -ge 5 ]; then rmdir "$_ald" 2>/dev/null || :; _ale=0; fi; fi;',
  'fi;',
  'sleep 0.1 2>/dev/null || { sleep 1; _ali=$((_ali+9)); }; _ali=$((_ali+1));',
  'done;'
].join(' ')
const POSIX_RELEASE_SOCK_LOCK =
  'rm -f "$_ald/$_aof" 2>/dev/null || :; rmdir "$_ald" 2>/dev/null || :;'
// Only proven unreachable/broken agent responses (exit 2 or exit 1 "communication with agent failed") allow takeover; timeouts stay inconclusive to preserve slow/interactive live agents.
const POSIX_PROBE_LIVE_SOCK = [
  'if command -v ssh-add >/dev/null 2>&1; then',
  '_apf="$_as.probe.$$"; rm -f "$_apf" 2>/dev/null || :;',
  'LC_ALL=C SSH_AUTH_SOCK="$_as" ssh-add -l >"$_apf" 2>&1 & _app=$!; _api=0;',
  'while kill -0 "$_app" 2>/dev/null && [ "$_api" -lt 10 ]; do sleep 0.2 2>/dev/null || { sleep 1; _api=$((_api+4)); }; _api=$((_api+1)); done;',
  'if kill -0 "$_app" 2>/dev/null; then kill "$_app" 2>/dev/null || :; kill -9 "$_app" 2>/dev/null || :; wait "$_app" 2>/dev/null || :; _arc=124;',
  'else wait "$_app"; _arc=$?; fi;',
  '_aout=$(cat "$_apf" 2>/dev/null || :); rm -f "$_apf" 2>/dev/null || :;',
  'case "$_arc:$_aout" in 2:*|1:*"communication with agent failed"*) ;; *) _alv=1;; esac;',
  'else _alv=1; fi;'
].join(' ')

/** Tiny inline launch fragment (~240 bytes) sourcing the private sync script prepared out-of-band so Windows launches stay well under 32 KB. */
export function orcadLaunchSshAuthSockParts(prepared?: PreparedLaunchSshAuthSock | null): {
  sync: string[]
  exportEnv: string[]
} {
  if (!prepared) {
    return { sync: [], exportEnv: [] }
  }
  const scriptQ = quotePosixShell(prepared.scriptPath)
  return {
    sync: [
      `orcad_auth_sock_env=; _ad="/tmp/orca-ssh-$(id -u)"; _ash=${scriptQ}; if [ -d "$_ad" ] && [ ! -L "$_ad" ] && [ -O "$_ad" ] && [ -f "$_ash" ] && [ ! -L "$_ash" ] && [ -O "$_ash" ]; then . "$_ash"; rm -f "$_ash" 2>/dev/null || :; fi;`
    ],
    exportEnv: [
      '{ [ -z "$orcad_auth_sock_env" ] || export SSH_AUTH_SOCK="$orcad_auth_sock_env"; } &&'
    ]
  }
}

const PREPARED_SOCK_RE = /^\/tmp\/orca-ssh-\d+\/a-([0-9a-f]{12})(?:-[0-9a-f]{8})?\.sock$/
const PREPARED_SCRIPT_RE = /^\/tmp\/orca-ssh-\d+\/a-([0-9a-f]{12})-[0-9a-f]{8}\.sh$/

export function parsePreparedLaunchSshAuthSock(
  output: string,
  userDataDir: string
): PreparedLaunchSshAuthSock | null {
  const hash = userDataDirHash(userDataDir)
  const isPreparedSock = (value: string): boolean => PREPARED_SOCK_RE.exec(value)?.[1] === hash
  const isPreparedScript = (value: string): boolean => PREPARED_SCRIPT_RE.exec(value)?.[1] === hash
  for (const rawLine of output.split(/\r?\n/u)) {
    const line = rawLine.trim()
    if (!line.startsWith(ORCA_SSH_AUTH_PREPARE_MARKER)) {
      continue
    }
    const parts = line.slice(ORCA_SSH_AUTH_PREPARE_MARKER.length).split(':')
    if (
      parts[0] === 'reuse' &&
      parts.length === 3 &&
      isPreparedSock(parts[1]) &&
      isPreparedScript(parts[2])
    ) {
      return { kind: 'reuse', sockPath: parts[1], scriptPath: parts[2] }
    }
    if (
      parts[0] === 'iso' &&
      parts.length === 4 &&
      /^[0-9a-f]{8}$/.test(parts[1]) &&
      isPreparedSock(parts[2]) &&
      isPreparedScript(parts[3])
    ) {
      return { kind: 'iso', nonce: parts[1], sockPath: parts[2], scriptPath: parts[3] }
    }
  }
  return null
}

/** Builds the standalone POSIX prepare (launch) or refresh command for the stable SSH_AUTH_SOCK symlink. */
export function posixOrcadSshAuthSockSyncSnippet(
  userDataDir: string,
  options: {
    mode: 'launch' | 'refresh'
    ownerId?: string
    ownerSeq?: number
    expectedIncarnation?: string
    persistentForwarding?: boolean
  }
): string {
  const normalizedDataDir = userDataDir.replace(/\/+$/, '') || '/'
  const hash = userDataDirHash(normalizedDataDir)
  const pactQ = quotePosixShell(`${normalizedDataDir}/.ssh-auth-active`)
  const maxBytes = String(ORCAD_SSH_AUTH_SOCK_MAX_BYTES)
  const ownerIdRaw = options.ownerId ?? orcadSshAuthOwnerId()
  const ownerId = quotePosixShell(ownerIdRaw)
  const ownerSeq = String(options.ownerSeq ?? ++nextSshAuthOwnerSeq)

  const dirSetup =
    '_ad="/tmp/orca-ssh-$(id -u)"; { [ -d "$_ad" ] || mkdir -m 700 "$_ad" 2>/dev/null || [ -d "$_ad" ]; } && [ -d "$_ad" ] && [ ! -L "$_ad" ] && [ -O "$_ad" ] && chmod 700 "$_ad" 2>/dev/null'
  const canReplace =
    '{ { [ ! -e "$_as" ] && [ ! -L "$_as" ]; } || { [ -L "$_as" ] && [ ! -d "$_as" ]; }; }'
  const fnWriteOwner =
    '_awo() { [ ! -d "$_as.owner" ] || return 0; _aot="$_as.owner.tmp.$$"; if ( printf "%s:%s" "$_ao" "$_aq" > "$_aot" ) 2>/dev/null && command mv -f "$_aot" "$_as.owner" 2>/dev/null; then :; else rm -f "$_aot" 2>/dev/null || :; fi; };'
  const fnLinkSrc =
    '_aln() { _alt="$_as.tmp.$$"; rm -f "$_alt" 2>/dev/null || :; if ln -s "$_at" "$_alt" 2>/dev/null && command mv -f "$_alt" "$_as" 2>/dev/null; then _awo; return 0; else rm -f "$_alt" 2>/dev/null || :; return 1; fi; };'
  const fnResolveSrc = [
    '_asrc() {',
    'case "$_ar" in /*) _at="$_ar";; *) _at="$(pwd)/$_ar";; esac;',
    '_acn="$(cd "$_ad" 2>/dev/null && pwd -P)/$(basename "$_as")"; _ac="$_at"; _am=0; _ah=0;',
    'while [ "$_ah" -lt 16 ]; do',
    '_acd="$(cd "$(dirname "$_ac")" 2>/dev/null && pwd -P)"; _an="${_acd:+$_acd/$(basename "$_ac")}";',
    'if [ "$_ac" = "$_as" ] || [ "$_an" = "$_as" ] || [ "$_an" = "$_acn" ]; then _am=1; break; fi;',
    '[ -L "$_ac" ] || break; _ax=$(readlink "$_ac" 2>/dev/null || :); [ -n "$_ax" ] || break;',
    'case "$_ax" in /*) _ac="$_ax";; *) _ac="$(dirname "$_ac")/$_ax";; esac; _ah=$((_ah+1));',
    'done; };'
  ].join(' ')
  const acquireLock = POSIX_ACQUIRE_SOCK_LOCK
  const releaseLock = POSIX_RELEASE_SOCK_LOCK
  const checkLiveOwner = [
    '_alv=0; _acr=$(cat "$_as.owner" 2>/dev/null || :); _aco=${_acr%:*}; _acs=${_acr##*:};',
    'case "$_acs" in ""|*[!0-9]*) _acs=0;; esac;',
    'if [ "$_aco" = "$_ao" ]; then if [ "$_acs" -gt "$_aq" ]; then _alv=1; fi;',
    `elif [ -S "$_as" ]; then ${POSIX_PROBE_LIVE_SOCK}`,
    'fi;'
  ].join(' ')
  const resolveActive = [
    `_anc=$(cat ${pactQ} 2>/dev/null || cat "$_ad/a-${hash}.active" 2>/dev/null || :);`,
    `case "$_anc" in [0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]) _ainc="$_anc"; _as="$_ad/a-${hash}-$_anc.sock";; *) _ainc=base; _as="$_ad/a-${hash}.sock";; esac;`
  ].join(' ')

  if (options.mode === 'launch') {
    const nonce = randomBytes(4).toString('hex')
    const fallbackNonce = randomBytes(4).toString('hex')
    const launchGenQ = quotePosixShell(randomBytes(4).toString('hex'))
    const udQ = quotePosixShell(normalizedDataDir)
    const writeGenBody = `if [ ! -d "$_as.gen" ]; then _agt="$_as.gen.tmp.$$"; if ( printf "%s" ${launchGenQ} > "$_agt" ) 2>/dev/null && command mv -f "$_agt" "$_as.gen" 2>/dev/null; then :; else rm -f "$_agt" 2>/dev/null || :; fi; fi;`
    const publishNonce = (nonceQ: string): string =>
      [
        `_apa=${pactQ}; _ata="$_ad/a-${hash}.active"; _apb=0;`,
        `if { [ -d ${udQ} ] || mkdir -p ${udQ} 2>/dev/null; } && [ ! -d "$_apa" ]; then`,
        `_aat="$_apa.tmp.$$"; if ( printf "%s" ${nonceQ} > "$_aat" ) 2>/dev/null && command mv -f "$_aat" "$_apa" 2>/dev/null; then rm -f "$_ata" 2>/dev/null || :; _apb=1; else rm -f "$_aat" 2>/dev/null || :; fi; fi;`,
        'if [ "$_apb" -eq 0 ] && [ ! -e "$_apa" ] && [ ! -L "$_apa" ] && [ ! -d "$_ata" ]; then',
        `_aat="$_ata.tmp.$$"; if ( printf "%s" ${nonceQ} > "$_aat" ) 2>/dev/null && command mv -f "$_aat" "$_ata" 2>/dev/null; then _apb=1; else rm -f "$_aat" 2>/dev/null || :; fi; fi;`
      ].join(' ')
    const fnLinkOwn = `_alf() { _ar="\${SSH_AUTH_SOCK:-}"; [ -n "$_ar" ] && { [ -S "$_ar" ] || [ ! -S "$_as" ] || [ "$_aco" != ${ownerId} ]; } || return 0; case "$_ar" in /*) _at="$_ar";; *) _at="$(pwd)/$_ar";; esac; { { [ ! -e "$_as" ] && [ ! -L "$_as" ]; } || { [ -L "$_as" ] && [ ! -d "$_as" ]; }; } || return 0; _acn="$(cd "$_ad" 2>/dev/null && pwd -P)/$(basename "$_as")"; _ac="$_at"; _am=0; _ah=0; while [ "$_ah" -lt 16 ]; do _acd="$(cd "$(dirname "$_ac")" 2>/dev/null && pwd -P)"; _an="\${_acd:+$_acd/$(basename "$_ac")}"; if [ "$_ac" = "$_as" ] || [ "$_an" = "$_as" ] || [ "$_an" = "$_acn" ]; then _am=1; break; fi; [ -L "$_ac" ] || break; _ax=$(readlink "$_ac" 2>/dev/null || :); [ -n "$_ax" ] || break; case "$_ax" in /*) _ac="$_ax";; *) _ac="$(dirname "$_ac")/$_ax";; esac; _ah=$((_ah+1)); done; [ "$_am" -eq 0 ] && ln -s "$_at" "$_as.tmp.$$" 2>/dev/null && command mv -f "$_as.tmp.$$" "$_as" 2>/dev/null || rm -f "$_as.tmp.$$" 2>/dev/null || :; };`
    const writeLaunchOwner = `_aot="$_as.owner.tmp.$$"; if ( printf "%s:%s" ${ownerId} ${ownerSeq} > "$_aot" ) 2>/dev/null && command mv -f "$_aot" "$_as.owner" 2>/dev/null; then :; else rm -f "$_aot" 2>/dev/null || :; fi;`
    const reuseScriptBody = [
      `orcad_auth_sock_env=; _aok=0; ${fnLinkOwn} _anc=$(cat ${pactQ} 2>/dev/null || cat "$_ad/a-${hash}.active" 2>/dev/null || :);`,
      `case "$_anc" in [0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]) _as="$_ad/a-${hash}-$_anc.sock";; *) _as="$_ad/a-${hash}.sock";; esac;`,
      `if [ "$_as" = "$_aprep" ] && [ "$(printf '%s' "$_as" | wc -c)" -le ${maxBytes} ]; then`,
      POSIX_ACQUIRE_SOCK_LOCK,
      'if [ "$_alk" -eq 1 ]; then _alv=0; _acr=$(cat "$_as.owner" 2>/dev/null || :); _aco=${_acr%:*}; _acs=${_acr##*:}; case "$_acs" in ""|*[!0-9]*) _acs=0;; esac;',
      `if [ "$_aco" != ${ownerId} ] && [ -S "$_as" ]; then ${POSIX_PROBE_LIVE_SOCK} fi;`,
      `if [ "$_alv" -eq 0 ]; then if [ "$_aco" != ${ownerId} ] || [ "$_acs" -le ${ownerSeq} ]; then if [ -z "\${SSH_AUTH_SOCK:-}" ] && [ -L "$_as" ]; then rm -f "$_as" 2>/dev/null || :; fi; _alf; ${writeLaunchOwner} fi; ${writeGenBody} _aok=1; orcad_auth_sock_env="$_as"; fi;`,
      `${POSIX_RELEASE_SOCK_LOCK} fi; fi;`,
      `if [ "$_aok" -eq 0 ]; then _as="$_ad/a-${hash}-${fallbackNonce}.sock";`,
      `if [ "$(printf '%s' "$_as" | wc -c)" -le ${maxBytes} ] && [ ! -e "$_as" ] && [ ! -L "$_as" ]; then`,
      writeLaunchOwner,
      '_alf;',
      writeGenBody,
      publishNonce(quotePosixShell(fallbackNonce)),
      'if [ "$_apb" -eq 1 ]; then orcad_auth_sock_env="$_as"; else rm -f "$_as" "$_as.owner" "$_as.gen" 2>/dev/null || :; fi; fi; fi;',
      `if [ -n "$orcad_auth_sock_env" ] && [ ! -S "$orcad_auth_sock_env" ]; then printf "%s\\n" ${ORCA_SSH_AUTH_SOCK_NEEDS_REFRESH_MARKER}; fi;`
    ].join(' ')
    const isoScriptBody = [
      `orcad_auth_sock_env=; ${fnLinkOwn} _aco=${ownerId}; _alf;`,
      writeGenBody,
      publishNonce(quotePosixShell(nonce)),
      'if [ "$_apb" -eq 1 ]; then orcad_auth_sock_env="$_as"; fi;',
      `if [ -n "$orcad_auth_sock_env" ] && [ ! -S "$orcad_auth_sock_env" ]; then printf "%s\\n" ${ORCA_SSH_AUTH_SOCK_NEEDS_REFRESH_MARKER}; fi;`
    ].join(' ')
    // Reclaim obsolete dead/absent incarnation links and stale launch scripts under per-socket lock, preserving current candidate and active link.
    const notNowActive = (sockVar: string): string =>
      `_anc2=$(cat ${pactQ} 2>/dev/null || cat "$_ad/a-${hash}.active" 2>/dev/null || :); [ "${sockVar}" != "$_ad/a-${hash}-$_anc2.sock" ]`
    const reclaimDeadOldLinks = [
      `for _ao2 in "$_ad/a-${hash}-"*.sock "$_ad/a-${hash}-"*.sock.owner "$_ad/a-${hash}-"*.sock.gen "$_ad/a-${hash}-"*.sh; do`,
      'case "$_ao2" in "$_as"|"$_as.owner"|"$_as.gen"|"$_aact"|"$_aact.owner"|"$_aact.gen"|"$_ash") continue;;',
      '*.sh) [ -f "$_ao2" ] && find "$_ao2" -mmin +1 2>/dev/null | grep -q . && rm -f "$_ao2" 2>/dev/null || :;;',
      '*.sock.owner|*.sock.gen) [ -e "$_ao2" ] || continue; _aos=${_ao2%.*};',
      `if mkdir "$_aos.lock" 2>/dev/null; then if touch "$_aos.lock/owner.$$" 2>/dev/null && [ "$(ls -1 "$_aos.lock" 2>/dev/null | grep -c "^owner\\.")" -eq 1 ]; then ${notNowActive('$_aos')} && [ ! -S "$_aos" ] && [ ! -L "$_aos" ] && find "$_ao2" -mmin +1 2>/dev/null | grep -q . && rm -f "$_ao2" 2>/dev/null || :; fi; rm -f "$_aos.lock/owner.$$" 2>/dev/null || :; rmdir "$_aos.lock" 2>/dev/null || :; fi;;`,
      '*.sock) [ -L "$_ao2" ] || continue;',
      `if mkdir "$_ao2.lock" 2>/dev/null; then if touch "$_ao2.lock/owner.$$" 2>/dev/null && [ "$(ls -1 "$_ao2.lock" 2>/dev/null | grep -c "^owner\\.")" -eq 1 ]; then ${notNowActive('$_ao2')} && [ -L "$_ao2" ] && [ ! -S "$_ao2" ] && rm -f "$_ao2" "$_ao2.owner" "$_ao2.gen" 2>/dev/null || :; fi; rm -f "$_ao2.lock/owner.$$" 2>/dev/null || :; rmdir "$_ao2.lock" 2>/dev/null || :; fi;;`,
      'esac; done;'
    ].join(' ')
    return [
      `umask 077; _ao=${ownerId}; _aq=${ownerSeq}; _ar="\${SSH_AUTH_SOCK:-}"; _aiso=0; _ares=; _ash=;`,
      `if ${dirSetup}; then`,
      fnWriteOwner,
      fnLinkSrc,
      fnResolveSrc,
      resolveActive,
      '_aact="$_as";',
      `if [ "$(printf '%s' "$_as" | wc -c)" -le ${maxBytes} ]; then ${acquireLock} if [ "$_alk" -eq 1 ]; then if ${canReplace}; then`,
      checkLiveOwner,
      // Keep prepare read-only on reused sockets so pre-spawn failures never redirect a running daemon; launch sync updates _as post-orcad_lock_claim.
      `if [ "$_alv" -eq 0 ] && { [ -n "$_ar" ] || [ ! -S "$_as" ]; }; then _ash="$_ad/a-${hash}-${nonce}.sh"; _ast="$_ash.tmp.$$"; if ( printf '_aprep="%s"\\n%s\\n' "$_as" ${quotePosixShell(reuseScriptBody)} > "$_ast" ) 2>/dev/null && command mv -f "$_ast" "$_ash" 2>/dev/null; then _ares="reuse:$_as:$_ash"; else rm -f "$_ast" 2>/dev/null || :; fi; else _aiso=1; fi; fi; ${releaseLock} else _aiso=1; fi; fi;`,
      `if [ "$_aiso" -eq 1 ]; then _as="$_ad/a-${hash}-${nonce}.sock"; _ash="$_ad/a-${hash}-${nonce}.sh";`,
      `if [ "$(printf '%s' "$_as" | wc -c)" -le ${maxBytes} ] && [ ! -e "$_as" ] && [ ! -L "$_as" ]; then`,
      `if [ -n "$_ar" ]; then _asrc; if [ "$_am" -eq 0 ] && _aln; then _ast="$_ash.tmp.$$"; if ( printf '_as="%s"\\n%s\\n' "$_as" ${quotePosixShell(isoScriptBody)} > "$_ast" ) 2>/dev/null && command mv -f "$_ast" "$_ash" 2>/dev/null; then _ares="iso:${nonce}:$_as:$_ash"; else rm -f "$_ast" "$_as" "$_as.owner" 2>/dev/null || :; fi; fi;`,
      `else _awo; _ast="$_ash.tmp.$$"; if ( printf '_as="%s"\\n%s\\n' "$_as" ${quotePosixShell(isoScriptBody)} > "$_ast" ) 2>/dev/null && command mv -f "$_ast" "$_ash" 2>/dev/null; then _ares="iso:${nonce}:$_as:$_ash"; else rm -f "$_ast" "$_as.owner" 2>/dev/null || :; fi; fi; fi; fi;`,
      `if [ -n "$_ares" ]; then ${reclaimDeadOldLinks} printf "%s%s\\n" ${quotePosixShell(ORCA_SSH_AUTH_PREPARE_MARKER)} "$_ares"; fi; fi;`
    ].join(' ')
  }

  const [expectedInc, expectedGen] = options.expectedIncarnation
    ? options.expectedIncarnation.split(':')
    : [undefined, undefined]
  const expectedIncGuard = expectedInc ? `[ "$_ainc" = ${quotePosixShell(expectedInc)} ] && ` : ''
  const expectedGenGuard = expectedGen ? `[ "$_acg" = ${quotePosixShell(expectedGen)} ] && ` : ''
  const readGen =
    '_acg=$(cat "$_as.gen" 2>/dev/null || :); case "$_acg" in ""|*[!0-9a-f]*) _acg=0;; esac;'
  const missingSockElse = `else if ${dirSetup}; then ${resolveActive} ${readGen} if ${expectedIncGuard}${expectedGenGuard}true; then printf "%s:%s:%s\\n" ${ORCA_SSH_AUTH_SOCK_UNAVAILABLE_MARKER} "$_ainc" "$_acg"; fi; fi; `
  const recheckActive = [
    `_anc2=$(cat ${pactQ} 2>/dev/null || cat "$_ad/a-${hash}.active" 2>/dev/null || :);`,
    `case "$_anc2" in [0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]) _ainc2="$_anc2"; _as2="$_ad/a-${hash}-$_anc2.sock";; *) _ainc2=base; _as2="$_ad/a-${hash}.sock";; esac;`
  ].join(' ')
  const staleIncElse = expectedInc
    ? ''
    : `else _acg2=$(cat "$_as2.gen" 2>/dev/null || :); case "$_acg2" in ""|*[!0-9a-f]*) _acg2=0;; esac; printf "%s:%s:%s\\n" ${ORCA_SSH_AUTH_SOCK_DEFERRED_MARKER} "$_ainc2" "$_acg2"; `
  return [
    `_ao=${ownerId}; _aq=${ownerSeq}; _ar="\${SSH_AUTH_SOCK:-}";`,
    fnWriteOwner,
    fnLinkSrc,
    fnResolveSrc,
    `if [ -n "$_ar" ] && [ -S "$_ar" ]; then if ${dirSetup}; then`,
    resolveActive,
    `if ${expectedIncGuard}[ "$(printf '%s' "$_as" | wc -c)" -le ${maxBytes} ]; then _asrc; ${acquireLock}`,
    `if [ "$_alk" -eq 1 ]; then ${recheckActive} if [ "$_ainc2" = "$_ainc" ]; then if [ "$_am" -eq 0 ] && ${canReplace}; then`,
    readGen,
    'if [ -L "$_as" ] && [ "$(readlink "$_as" 2>/dev/null || :)" = "$_at" ]; then _acr=$(cat "$_as.owner" 2>/dev/null || :); _aco=${_acr%:*}; _acs=${_acr##*:}; case "$_acs" in ""|*[!0-9]*) _acs=0;; esac; if [ "$_aco" = "$_ao" ] && [ "$_acs" -lt "$_aq" ]; then _awo; fi; else',
    checkLiveOwner,
    `if ${expectedGenGuard}[ "$_alv" -eq 0 ]; then _aln || printf "%s:%s:%s\\n" ${ORCA_SSH_AUTH_SOCK_DEFERRED_MARKER} "$_ainc" "$_acg";`,
    `elif ${expectedGenGuard}[ "$_aco" != "$_ao" ]; then printf "%s:%s:%s\\n" ${ORCA_SSH_AUTH_SOCK_DEFERRED_MARKER} "$_ainc" "$_acg"; fi; fi; fi; ${staleIncElse}fi;`,
    releaseLock,
    expectedGen
      ? `else printf "%s:%s:%s\\n" ${ORCA_SSH_AUTH_SOCK_DEFERRED_MARKER} "$_ainc" ${quotePosixShell(expectedGen)}; fi; fi; fi; ${missingSockElse}fi;`
      : `else ${readGen} printf "%s:%s:%s\\n" ${ORCA_SSH_AUTH_SOCK_DEFERRED_MARKER} "$_ainc" "$_acg"; fi; fi; fi; ${missingSockElse}fi;`
  ].join(' ')
}

export function orcadPrepareLaunchSshAuthSockCommand(
  host: RemoteHostPlatform,
  userDataDir: string,
  options?: { ownerId?: string; ownerSeq?: number; persistentForwarding?: boolean }
): string | null {
  return isWindowsRemoteHost(host) || options?.persistentForwarding === false
    ? null
    : posixOrcadSshAuthSockSyncSnippet(userDataDir, { mode: 'launch', ...options })
}

export function orcadRefreshSshAuthSockCommand(
  host: RemoteHostPlatform,
  userDataDir: string,
  options?: { ownerId?: string; expectedIncarnation?: string }
): string | null {
  return isWindowsRemoteHost(host)
    ? null
    : `umask 077; ${posixOrcadSshAuthSockSyncSnippet(userDataDir, { mode: 'refresh', ...options })}`
}
