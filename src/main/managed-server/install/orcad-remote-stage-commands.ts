/** POSIX shell command builders for staged remote orcad installs serialized against install-lock takeover. */
import { ORCAD_NODE_RUNTIME_MARKER_FILENAME } from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { RELAY_INSTALL_LOCK_NAME } from '../../../shared/remote-runtime/relay/relay-install-lock-name'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { ORCAD_LOG_FILENAME } from './orcad-remote-host-support'
import type { InstallLockOwnerFile } from './remote-install-lock-commands'
import { INSTALL_LOCK_FENCE_EXIT_CODE } from './remote-install-lock-holder-commands'
import { RUNTIME_REF_NODE_PREFIX } from './remote-node-runtime-store-inventory'

export const REMOTE_STAGE_PREFIX = '.stage-'
export const STAGE_MUTEX_BUSY_EXIT_CODE = 78
// Distinct from acquisition BUSY (78) so execWithStealMutexRetry never replays a command after mutation has begun.
const STAGE_MUTEX_LEASE_LOST_EXIT_CODE = 79
const INTERNAL_STAGE_CASE = '.prev|.tmp-prev|.added|.rb|.promoting|.promoting-complete'

function assertInstallLockOwnerStatement(slotDir: string, owner: InstallLockOwnerFile): string {
  const escapedOwnerPath = quotePosixShell(
    `${slotDir.replace(/\/+$/u, '')}/${RELAY_INSTALL_LOCK_NAME}/${owner.fileName}`
  )
  return `matches_token ${escapedOwnerPath} ${quotePosixShell(owner.token)} || exit ${INSTALL_LOCK_FENCE_EXIT_CODE}`
}

/** Acquire the same `.install-lock.steal.<gen>` mutex used by `posixStealInstallLockCommand` and define `rv` to verify/renew the lease. */
function acquireInstallStealMutexStatements(
  slotDir: string,
  owner: InstallLockOwnerFile,
  assertOwner: string
): string {
  const escapedStealPrefix = quotePosixShell(
    `${slotDir.replace(/\/+$/u, '')}/${RELAY_INSTALL_LOCK_NAME}.steal`
  )
  const escapedToken = quotePosixShell(owner.token)
  return [
    // Tokens are written without a newline. Fall back to cat for newline-terminated or multiline input.
    'matches_token() { token_value=; if IFS= read -r token_value 2>/dev/null < "$1"; then token_value=$(cat "$1" 2>/dev/null); fi; [ "$token_value" = "$2" ]; };',
    `${assertOwner};`,
    `steal_root=${escapedStealPrefix};`,
    'owns_steal=0; steal_generation=0; steal="$steal_root.$steal_generation";',
    'while :; do',
    '  steal_err=$(mkdir "$steal" 2>&1) && { owns_steal=1; break; };',
    '  if [ ! -e "$steal" ] && [ ! -L "$steal" ]; then',
    '    steal_err=$(mkdir "$steal" 2>&1) && { owns_steal=1; break; };',
    '    if [ ! -e "$steal" ] && [ ! -L "$steal" ]; then printf \'%s\\n\' "$steal_err" >&2; exit 1; fi;',
    '  fi;',
    '  steal_mtime=$(stat -c %Y "$steal" 2>/dev/null || stat -f %m "$steal" 2>/dev/null) && steal_now=$(date +%s) && steal_age=$((steal_now - steal_mtime)) || break;',
    '  if [ "${steal_age:-0}" -le 120 ] 2>/dev/null; then break; fi;',
    '  steal_generation=$((steal_generation + 1)); steal="$steal_root.$steal_generation";',
    'done;',
    `[ "$owns_steal" = 1 ] || exit ${STAGE_MUTEX_BUSY_EXIT_CODE};`,
    'next_steal="$steal_root.$((steal_generation + 1))";',
    // Tag this mutex with a unique holder id and only remove our own generation while well inside the 120s lease; leaving stale lower generations preserves single-generation mutual exclusion.
    `steal_id=${escapedToken}-"$$";`,
    'if ! printf \'%s\' "$steal_id" > "$steal/.holder" 2>/dev/null; then rm -rf -- "$steal" 2>/dev/null || true; exit 1; fi;',
    'release_steal() {',
    '  if matches_token "$steal/.holder" "$steal_id" && [ ! -e "$next_steal" ] && [ ! -L "$next_steal" ] && steal_em=$(stat -c %Y "$steal" 2>/dev/null || stat -f %m "$steal" 2>/dev/null) && steal_en=$(date +%s) && [ "$((steal_en - steal_em))" -le 100 ] 2>/dev/null; then',
    '    rm -rf -- "$steal" 2>/dev/null || true;',
    '  fi;',
    '};',
    "trap 'release_steal' EXIT;",
    // Define `rv` once so scripts stay well under gateway exec budgets, re-checking ownership and successor generation after `touch`.
    'rv() {',
    `  ${assertOwner};`,
    `  matches_token "$steal/.holder" "$steal_id" || exit ${STAGE_MUTEX_LEASE_LOST_EXIT_CODE};`,
    `  [ ! -e "$next_steal" ] && [ ! -L "$next_steal" ] || exit ${STAGE_MUTEX_LEASE_LOST_EXIT_CODE};`,
    `  steal_m=$(stat -c %Y "$steal" 2>/dev/null || stat -f %m "$steal" 2>/dev/null) && steal_n=$(date +%s) && [ "$((steal_n - steal_m))" -le 90 ] 2>/dev/null || exit ${STAGE_MUTEX_LEASE_LOST_EXIT_CODE};`,
    '  touch -c "$steal" 2>/dev/null || true;',
    `  ${assertOwner};`,
    `  matches_token "$steal/.holder" "$steal_id" && [ ! -e "$next_steal" ] && [ ! -L "$next_steal" ] || exit ${STAGE_MUTEX_LEASE_LOST_EXIT_CODE};`,
    '};',
    'rv;'
  ].join(' ')
}

/** Define POSIX-portable recursive rollback functions (`rb_added`, `rb_prev`, `rollback_dir`) using subshell recursion for variable isolation. */
function defineRollbackFunctionsStatements(escapedComplete: string): string[] {
  const fenceCodes = `[ "$st" -eq ${INSTALL_LOCK_FENCE_EXIT_CODE} ] || [ "$st" -eq ${STAGE_MUTEX_LEASE_LOST_EXIT_CODE} ]`
  return [
    'rb_added() {',
    '  rb_ok=1;',
    '  for e in "$1"/* "$1"/.[!.]* "$1"/..?*; do',
    '    [ -e "$e" ] || [ -L "$e" ] || continue;',
    '    n=${e##*/}; p=${2:+$2/}$n;',
    '    if [ -d "$e" ] && [ ! -L "$e" ]; then',
    `      (rb_added "$e" "$p"); st=$?; if [ "$st" -ne 0 ]; then if ${fenceCodes}; then exit "$st"; fi; rb_ok=0; fi;`,
    '      rmdir -- "$e" 2>/dev/null || true;',
    '    else',
    '      rv;',
    '      if [ -e "$slot/$p" ] || [ -L "$slot/$p" ]; then',
    '        dst="$rb_stage/.rb/added/$p";',
    '        if mkdir -p -- "${dst%/*}" 2>/dev/null && rm -rf -- "$dst" 2>/dev/null && mv -- "$slot/$p" "$dst" 2>/dev/null; then rm -f -- "$e" 2>/dev/null || true; else rb_ok=0; fi;',
    '      else',
    '        rm -f -- "$e" 2>/dev/null || true;',
    '      fi;',
    '    fi;',
    '  done;',
    '  [ "$rb_ok" = 1 ] || return 1;',
    '};',
    'rb_prev() {',
    '  rb_ok=1;',
    '  for e in "$1"/* "$1"/.[!.]* "$1"/..?*; do',
    '    [ -e "$e" ] || [ -L "$e" ] || continue;',
    '    n=${e##*/}; p=${2:+$2/}$n; target="$slot/$p";',
    '    if [ -d "$e" ] && [ ! -L "$e" ] && [ -d "$target" ] && [ ! -L "$target" ]; then',
    `      (rb_prev "$e" "$p"); st=$?; if [ "$st" -ne 0 ]; then if ${fenceCodes}; then exit "$st"; fi; rb_ok=0; fi;`,
    '      rmdir -- "$e" 2>/dev/null || true;',
    '    else',
    '      rv;',
    '      if [ "$e" -ef "$target" ] 2>/dev/null; then',
    '        rm -f -- "$e" 2>/dev/null || true;',
    '      elif [ -f "$e" ] && [ ! -L "$e" ] && [ -f "$target" ] && [ ! -L "$target" ]; then',
    '        mv -f -- "$e" "$target" 2>/dev/null || rb_ok=0;',
    '      elif [ -e "$target" ] || [ -L "$target" ]; then',
    '        dst="$rb_stage/.rb/prev/$p";',
    '        { mkdir -p -- "${dst%/*}" 2>/dev/null && rm -rf -- "$dst" 2>/dev/null && mv -- "$target" "$dst" 2>/dev/null && mv -- "$e" "$target" 2>/dev/null; } || rb_ok=0;',
    '      else',
    '        { mkdir -p -- "${target%/*}" 2>/dev/null && mv -- "$e" "$target" 2>/dev/null; } || rb_ok=0;',
    '      fi;',
    '    fi;',
    '  done;',
    '  [ "$rb_ok" = 1 ] || return 1;',
    '};',
    'rollback_dir() {',
    '  rb_stage=$1; restore_complete=$2; rollback_ok=1; rv;',
    `  if [ -d "$rb_stage/.added" ]; then (rb_added "$rb_stage/.added" ""); st=$?; if [ "$st" -ne 0 ]; then if ${fenceCodes}; then exit "$st"; fi; rollback_ok=0; fi; fi;`,
    `  if [ -d "$rb_stage/.prev" ]; then (rb_prev "$rb_stage/.prev" ""); st=$?; if [ "$st" -ne 0 ]; then if ${fenceCodes}; then exit "$st"; fi; rollback_ok=0; fi; fi;`,
    '  rv;',
    `  if [ "$restore_complete" = 1 ] && [ "$rollback_ok" = 1 ]; then (: > "$slot"/${escapedComplete}) 2>/dev/null || rollback_ok=0; fi;`,
    '};'
  ]
}

/** Reclaim orphaned stages (recovering any interrupted promotion first) and incomplete slot files under the held lock before uploading. */
export function prepareRemoteStageCommand(
  slotDir: string,
  stageDir: string,
  installCompleteFilename: string,
  owner: InstallLockOwnerFile
): string {
  const escapedSlot = quotePosixShell(slotDir)
  const escapedStage = quotePosixShell(stageDir)
  const escapedLock = quotePosixShell(RELAY_INSTALL_LOCK_NAME)
  const escapedComplete = quotePosixShell(installCompleteFilename)
  const escapedRuntimeMarker = quotePosixShell(ORCAD_NODE_RUNTIME_MARKER_FILENAME)
  const escapedLog = quotePosixShell(ORCAD_LOG_FILENAME)
  const assertOwner = assertInstallLockOwnerStatement(slotDir, owner)
  return [
    `slot=${escapedSlot};`,
    acquireInstallStealMutexStatements(slotDir, owner, assertOwner),
    ...defineRollbackFunctionsStatements(escapedComplete),
    `trash=${quotePosixShell(`${stageDir}-gc`)};`,
    'mkdir -m 700 -- "$trash" || exit 1;',
    `for stale in "$slot"/${REMOTE_STAGE_PREFIX}*; do`,
    '  [ -e "$stale" ] || [ -L "$stale" ] || continue;',
    '  [ "$stale" = "$trash" ] && continue;',
    '  rv;',
    // Recover an interrupted promotion's rollback backups before quarantining the stage so the previous slot survives failed retries.
    `  if [ -d "$stale" ] && [ ! -L "$stale" ] && [ ! -e "$slot"/${escapedComplete} ] && [ ! -L "$slot"/${escapedComplete} ] && { [ -e "$stale/.promoting-complete" ] || [ -e "$stale/.promoting" ]; }; then`,
    '    rc=0; if [ -e "$stale/.promoting-complete" ]; then rc=1; fi;',
    '    rollback_dir "$stale" "$rc";',
    '    [ "$rollback_ok" = 1 ] || exit 1;',
    '  fi;',
    '  rv;',
    // Quarantine with O(1) rename inside the lease; recursive chmod/rm runs after releasing the steal mutex so slow NFS never expires it.
    '  mv -- "$stale" "$trash/${stale##*/}" || exit 1;',
    'done;',
    // Preserve an existing complete slot until replacement is verified, and preserve runtime logs/markers even on incomplete slots.
    `if [ ! -e "$slot"/${escapedComplete} ] && [ ! -L "$slot"/${escapedComplete} ]; then`,
    '  for existing in "$slot"/* "$slot"/.[!.]* "$slot"/..?*; do',
    '    [ -e "$existing" ] || [ -L "$existing" ] || continue;',
    '    name=${existing##*/};',
    `    case "$name" in ${escapedLock}|${RELAY_INSTALL_LOCK_NAME}.steal.*|${RELAY_INSTALL_LOCK_NAME}.tombstone.*|${REMOTE_STAGE_PREFIX}*|${escapedRuntimeMarker}|${RUNTIME_REF_NODE_PREFIX}*|${escapedLog}|.orcad-*) continue;; esac;`,
    '    rv;',
    '    mv -- "$existing" "$trash/$name" || exit 1;',
    '  done;',
    'fi;',
    'rv;',
    `mkdir -m 700 -- ${escapedStage} || exit 1;`,
    'release_steal;',
    'chmod -R u+w "$trash" 2>/dev/null || true;',
    'rm -rf -- "$trash" 2>/dev/null || true'
  ].join(' ')
}

/** Build a POSIX-portable promotion command serialized against lock takeover via the steal mutex. */
export function promoteStagedRemoteInstallCommand(
  slotDir: string,
  stageDir: string,
  installCompleteFilename: string,
  owner: InstallLockOwnerFile
): string {
  const escapedSlot = quotePosixShell(slotDir)
  const escapedStage = quotePosixShell(stageDir)
  const escapedLock = quotePosixShell(RELAY_INSTALL_LOCK_NAME)
  const escapedComplete = quotePosixShell(installCompleteFilename)
  const assertOwner = assertInstallLockOwnerStatement(slotDir, owner)
  const fenceCodes = `[ "$ps" -ne ${INSTALL_LOCK_FENCE_EXIT_CODE} ] && [ "$ps" -ne ${STAGE_MUTEX_LEASE_LOST_EXIT_CODE} ]`
  return [
    `stage=${escapedStage}; slot=${escapedSlot};`,
    acquireInstallStealMutexStatements(slotDir, owner, assertOwner),
    ...defineRollbackFunctionsStatements(escapedComplete),
    `[ ! -e "$stage"/${escapedLock} ] && [ ! -L "$stage"/${escapedLock} ] || exit 1;`,
    `rm -f -- "$stage"/${escapedComplete} || exit 1;`,
    // Validate top-level staged entry names before touching any existing slot files.
    'for entry in "$stage"/* "$stage"/.[!.]* "$stage"/..?*; do',
    '  [ -e "$entry" ] || [ -L "$entry" ] || continue;',
    '  name=${entry##*/};',
    `  case "$name" in ${escapedLock}|${RELAY_INSTALL_LOCK_NAME}.steal.*|${RELAY_INSTALL_LOCK_NAME}.tombstone.*|${REMOTE_STAGE_PREFIX}*|${INTERNAL_STAGE_CASE}) exit 1;; esac;`,
    'done;',
    'rv;',
    `had_complete=0; if [ -e "$slot"/${escapedComplete} ] || [ -L "$slot"/${escapedComplete} ]; then had_complete=1; fi;`,
    'mkdir -m 700 -- "$stage/.added" "$stage/.prev" "$stage/.tmp-prev" || exit 1;',
    'if [ "$had_complete" = 1 ]; then (: > "$stage/.promoting-complete") || exit 1; else (: > "$stage/.promoting") || exit 1; fi;',
    `rm -f -- "$slot"/${escapedComplete} || exit 1;`,
    // Recurse into existing directories so live dirs (e.g. bin/) remain continuously available while regular files swap via atomic mv -f.
    'promote_dir() {',
    '  for e in "$1"/* "$1"/.[!.]* "$1"/..?*; do',
    '    [ -e "$e" ] || [ -L "$e" ] || continue;',
    '    n=${e##*/};',
    `    if [ -z "$3" ]; then case "$n" in ${INTERNAL_STAGE_CASE}) continue;; esac; fi;`,
    '    p=${3:+$3/}$n; dst="$2/$n"; rv;',
    '    if [ -d "$e" ] && [ ! -L "$e" ] && [ -d "$dst" ] && [ ! -L "$dst" ]; then',
    '      (promote_dir "$e" "$dst" "$p") || exit $?;',
    '    elif [ -f "$e" ] && [ ! -L "$e" ] && [ -f "$dst" ] && [ ! -L "$dst" ]; then',
    '      prev="$stage/.prev/$p"; tmp="$stage/.tmp-prev/$p";',
    '      mkdir -p -- "${prev%/*}" "${tmp%/*}" || exit 1;',
    '      rm -rf -- "$prev" "$tmp" 2>/dev/null || true;',
    '      if ! { ln -- "$dst" "$prev" 2>/dev/null || { rm -f -- "$tmp" 2>/dev/null; cp -p -- "$dst" "$tmp" 2>/dev/null && mv -f -- "$tmp" "$prev" 2>/dev/null; }; }; then',
    '        rm -f -- "$tmp" "$prev" 2>/dev/null || true; exit 1;',
    '      fi;',
    '      rv; mv -f -- "$e" "$dst" || exit 1;',
    '    elif [ -e "$dst" ] || [ -L "$dst" ]; then',
    '      prev="$stage/.prev/$p"; mkdir -p -- "${prev%/*}" || exit 1;',
    '      rm -rf -- "$prev" && mv -- "$dst" "$prev" || exit 1;',
    '      rv; mv -- "$e" "$dst" || exit 1;',
    '    else',
    '      add="$stage/.added/$p"; [ -z "$3" ] || mkdir -p -- "${add%/*}" || exit 1;',
    '      { (: > "$add") && mv -- "$e" "$dst"; } || { rm -f -- "$add" 2>/dev/null || true; exit 1; };',
    '    fi;',
    '  done;',
    '};',
    `(promote_dir "$stage" "$slot" ""); ps=$?; if [ "$ps" -ne 0 ]; then if ${fenceCodes}; then rollback_dir "$stage" "$had_complete"; fi; exit "$ps"; fi;`,
    // Publish .install-complete while rollback backups still exist, then quarantine stages via O(1) mv and delete outside the lease.
    'rv;',
    `(: > "$slot"/${escapedComplete}) || { rollback_dir "$stage" "$had_complete"; exit 1; };`,
    `trash=${quotePosixShell(`${stageDir}-gc`)};`,
    'if (rv) && mkdir -m 700 -- "$trash" 2>/dev/null; then',
    `  for stale in "$slot"/${REMOTE_STAGE_PREFIX}*; do`,
    '    [ -e "$stale" ] || [ -L "$stale" ] || continue;',
    '    [ "$stale" = "$trash" ] && continue;',
    '    (rv) || break;',
    '    mv -- "$stale" "$trash/${stale##*/}" 2>/dev/null || true;',
    '  done;',
    '  release_steal;',
    '  chmod -R u+w "$trash" 2>/dev/null || true;',
    '  rm -rf -- "$trash" 2>/dev/null || true;',
    'fi'
  ].join(' ')
}

/** Read-only check for leftover `.stage-*` directories in a completed remote POSIX slot. */
export function hasOrphanRemotePosixStagesCommand(slotDir: string): string {
  const escapedSlot = quotePosixShell(slotDir)
  return `for stale in ${escapedSlot}/${REMOTE_STAGE_PREFIX}*; do if [ -e "$stale" ] || [ -L "$stale" ]; then echo FOUND; exit 0; fi; done; echo NONE`
}

/** Sweep leftover `.stage-*` directories in a completed remote POSIX slot while the caller already holds `.install-lock`. */
export function sweepLockedRemotePosixStagesCommand(
  slotDir: string,
  installCompleteFilename: string,
  owner: InstallLockOwnerFile
): string {
  const escapedSlot = quotePosixShell(slotDir)
  const escapedComplete = quotePosixShell(installCompleteFilename)
  const assertOwner = assertInstallLockOwnerStatement(slotDir, owner)
  return [
    `slot=${escapedSlot};`,
    `found=0; for stale in "$slot"/${REMOTE_STAGE_PREFIX}*; do [ -e "$stale" ] || [ -L "$stale" ] && { found=1; break; }; done; [ "$found" = 1 ] || exit 0;`,
    acquireInstallStealMutexStatements(slotDir, owner, assertOwner),
    `[ -e "$slot"/${escapedComplete} ] || exit 0;`,
    `trash=${quotePosixShell(`${slotDir.replace(/\/+$/u, '')}/${REMOTE_STAGE_PREFIX}${owner.token}-gc`)};`,
    'if (rv) && mkdir -m 700 -- "$trash" 2>/dev/null; then',
    `  for stale in "$slot"/${REMOTE_STAGE_PREFIX}*; do`,
    '    [ -e "$stale" ] || [ -L "$stale" ] || continue;',
    '    [ "$stale" = "$trash" ] && continue;',
    '    (rv) || break;',
    '    mv -- "$stale" "$trash/${stale##*/}" 2>/dev/null || true;',
    '  done;',
    '  release_steal;',
    '  chmod -R u+w "$trash" 2>/dev/null || true;',
    '  rm -rf -- "$trash" 2>/dev/null || true;',
    'fi'
  ].join(' ')
}

/** A fenced install command found another Orca window now owns the install lock. */
export class OrcadInstallTakenOverError extends Error {
  constructor(cause: unknown) {
    super(
      'Another Orca window took over installing the Orca server in this distro, so this window stopped its own install. Try connecting again.',
      { cause }
    )
    this.name = 'OrcadInstallTakenOverError'
  }
}

/** The guest process holding this install's lock exited mid-install. */
export class OrcadInstallHolderLostError extends Error {
  constructor(cause: unknown) {
    super(
      'Orca lost track of its own install in this distro, so it stopped. Try connecting again.',
      {
        cause
      }
    )
    this.name = 'OrcadInstallHolderLostError'
  }
}
