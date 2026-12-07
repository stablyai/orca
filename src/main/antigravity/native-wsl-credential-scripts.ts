export const WSL_CREDENTIAL_CONFLICT_EXIT = 3
export const WSL_CREDENTIAL_PUBLISHED_CONFLICT_EXIT = 4
export const WSL_CREDENTIAL_UNPUBLISHED_EXIT = 5

// agy inside WSL always uses its file store (it detects WSL like isAntigravityFileStorageHost).
const FILE = '"$HOME/.gemini/antigravity-cli/antigravity-oauth-token"'

// Shared guest helpers: private regular file/dir checks and crash-safe stage reconciliation.
const STAGE_HELPERS = `
safe_file() {
  [ ! -L "$1" ] && [ -f "$1" ] || return 1
  ms=$(stat -c '%a %s' -- "$1" 2>/dev/null) || return 1
  m=\${ms% *}
  s=\${ms#* }
  case "$m" in *00) ;; *) return 1 ;; esac
  [ "$s" -le 65536 ]
}
safe_dir() {
  [ ! -L "$1" ] && [ -d "$1" ] || return 1
  m=$(stat -c %a -- "$1" 2>/dev/null) || return 1
  case "$m" in *00) ;; *) return 1 ;; esac
}
archive_stage() {
  bak=$(mktemp "$stage/$1.XXXXXX" 2>/dev/null) && mv -f -- "$2" "$bak" 2>/dev/null
}
reconcile_stage() {
  active="$stage/active.displaced"
  active_tmp="$stage/active.tmp"
  if [ -e "$active" ] || [ -L "$active" ]; then
    if [ ! -L "$active" ] && [ ! -s "$active" ]; then
      rm -f -- "$active" "$active_tmp" 2>/dev/null || true
    elif [ ! -e "$f" ] && [ ! -L "$f" ] && [ ! -L "$active_tmp" ] && [ -f "$active_tmp" ]; then
      if ln -nT -- "$active" "$f" 2>/dev/null; then
        rm -f -- "$active" "$active_tmp" 2>/dev/null || true
      elif [ -e "$f" ] || [ -L "$f" ]; then
        if archive_stage recovered "$active"; then
          rm -f -- "$active_tmp" 2>/dev/null || true
        fi
      else
        return 1
      fi
    elif archive_stage recovered "$active"; then
      rm -f -- "$active_tmp" 2>/dev/null || true
    fi
  else
    rm -f -- "$active_tmp" 2>/dev/null || true
  fi
}
`

// Same safety bar as the host file reader: a private regular file no larger than 64 KiB.
// Shares the guest switch lock when present so concurrent switches never look momentarily absent.
export const WSL_CREDENTIAL_READ_SCRIPT = `
f=${FILE}
stage="\${f%/*}/.orca-wsl-switch"
${STAGE_HELPERS}
if safe_dir "$stage" && [ ! -L "$stage/lock" ] && [ -f "$stage/lock" ] && [ -r "$stage/lock" ] && command -v flock >/dev/null 2>&1; then
  exec 9<"$stage/lock"
  if flock -s 9 2>/dev/null; then
    if [ -e "$stage/active.displaced" ] || [ -L "$stage/active.displaced" ] || [ -e "$stage/active.tmp" ] || [ -L "$stage/active.tmp" ]; then
      if flock -x 9 2>/dev/null; then
        reconcile_stage || { echo unsafe; exit 0; }
      elif [ ! -e "$f" ] && [ ! -L "$f" ]; then
        echo unsafe; exit 0
      fi
    fi
  fi
fi
if [ ! -e "$f" ] && [ ! -L "$f" ]; then echo missing; exit 0; fi
safe_file "$f" || { echo unsafe; exit 0; }
encoded=$(base64 < "$f") || { echo unsafe; exit 0; }
printf 'present:%s\\n' "$encoded" | tr -d '\\n'
`

// Displace-verify-link compare-and-swap inside the guest: agy ignores locks, so the hash
// check must cover the exact file being replaced and publication must refuse to overwrite.
// $1 is the expected file's sha256 (or - for none); $2 is the new credential's sha256.
export const WSL_CREDENTIAL_WRITE_SCRIPT = `
set -eu
command -v sha256sum >/dev/null 2>&1 && command -v stat >/dev/null 2>&1 && command -v flock >/dev/null 2>&1 || exit 1
expected=$1
want=$2
f=${FILE}
dir=\${f%/*}
stage="$dir/.orca-wsl-switch"
${STAGE_HELPERS}
digest() {
  out=$(sha256sum < "$1" 2>/dev/null) || return 1
  printf '%s\\n' "\${out%% *}"
}
matches_expected() {
  safe_file "$1" && [ "$(digest "$1")" = "$expected" ]
}
umask 077
mkdir -p -- "$dir" "$stage"
safe_dir "$stage" || exit 1
[ ! -L "$stage/lock" ] || exit 1
exec 9>"$stage/lock"
flock -x 9 2>/dev/null || exit 1
rm -f -- "$stage/active.tmp.link"
reconcile_stage || exit 1
[ ! -e "$stage/active.displaced" ] && [ ! -L "$stage/active.displaced" ] || exit 1
if [ "$expected" = - ]; then
  [ ! -e "$f" ] && [ ! -L "$f" ] || exit ${WSL_CREDENTIAL_CONFLICT_EXIT}
else
  matches_expected "$f" || exit ${WSL_CREDENTIAL_CONFLICT_EXIT}
fi
tmp=
probe=
displaced=
moved=0
published=0
retire_displaced() {
  if [ -e "$displaced" ] || [ -L "$displaced" ]; then
    archive_stage conflict "$displaced" && displaced=
  else
    displaced=
  fi
}
restore_displaced() {
  if ln -nT -- "$displaced" "$f" 2>/dev/null; then
    rm -f -- "$displaced"
    displaced=
  elif [ -e "$f" ] || [ -L "$f" ]; then
    retire_displaced
  fi
}
cleanup() {
  trap '' HUP INT TERM QUIT PIPE
  set +e
  if [ "$published" -eq 0 ] && [ -n "$tmp" ] && [ "$f" -ef "$tmp" ]; then
    published=1
  fi
  [ -n "$probe" ] && rm -f -- "$probe"
  if [ "$published" -eq 1 ]; then
    [ -n "$tmp" ] && rm -f -- "$tmp"
    tmp=
    if [ -n "$displaced" ]; then
      if matches_expected "$displaced"; then
        rm -f -- "$displaced"
        displaced=
      else
        retire_displaced
      fi
    fi
    return 0
  fi
  if [ -n "$displaced" ]; then
    if [ "$moved" -eq 1 ] || [ -L "$displaced" ] || [ -s "$displaced" ]; then
      restore_displaced
    else
      rm -f -- "$displaced"
      displaced=
    fi
  fi
  if [ -n "$tmp" ] && { [ -z "$displaced" ] || [ -e "$f" ] || [ -L "$f" ]; }; then
    rm -f -- "$tmp"
    tmp=
  fi
}
on_signal() {
  cleanup
  trap - EXIT
  exit "$1"
}
trap cleanup EXIT
trap 'on_signal 129' HUP
trap 'on_signal 130' INT
trap 'on_signal 131' QUIT
trap 'on_signal 141' PIPE
trap 'on_signal 143' TERM
tmp="$stage/active.tmp"
(set -C; : > "$tmp") 2>/dev/null || exit 1
probe="\${tmp}.link"
cat > "$tmp"
[ "$(digest "$tmp")" = "$want" ] || exit 1
ln -nT -- "$tmp" "$probe" 2>/dev/null || exit 1
rm -f -- "$probe"
probe=
if [ "$expected" = - ]; then
  printf 'publishing\\n'
  if ln -nT -- "$tmp" "$f" 2>/dev/null || [ "$f" -ef "$tmp" ]; then
    published=1
    exit 0
  fi
  if [ -e "$f" ] || [ -L "$f" ]; then exit ${WSL_CREDENTIAL_CONFLICT_EXIT}; fi
  exit ${WSL_CREDENTIAL_UNPUBLISHED_EXIT}
fi
displaced="$stage/active.displaced"
(set -C; : > "$displaced") 2>/dev/null || exit 1
if ! mv -f -- "$f" "$displaced" 2>/dev/null; then
  if { [ ! -e "$f" ] && [ ! -L "$f" ]; } || [ -d "$f" ] || [ -L "$f" ]; then
    exit ${WSL_CREDENTIAL_CONFLICT_EXIT}
  fi
  exit 1
fi
moved=1
if matches_expected "$displaced"; then
  printf 'publishing\\n'
  if ln -nT -- "$tmp" "$f" 2>/dev/null || [ "$f" -ef "$tmp" ]; then
    published=1
    # Shrink the post-publish SIGKILL window before verifying displaced.
    rm -f -- "$tmp"
    tmp=
    if matches_expected "$displaced"; then
      rm -f -- "$displaced"
      displaced=
      exit 0
    fi
    retire_displaced || true
    exit ${WSL_CREDENTIAL_PUBLISHED_CONFLICT_EXIT}
  fi
  if [ -e "$f" ] || [ -L "$f" ]; then
    if safe_file "$f" && [ -s "$f" ] && matches_expected "$displaced"; then
      rm -f -- "$displaced"
      displaced=
    else
      retire_displaced || true
    fi
    exit ${WSL_CREDENTIAL_CONFLICT_EXIT}
  fi
  exit ${WSL_CREDENTIAL_UNPUBLISHED_EXIT}
fi
exit ${WSL_CREDENTIAL_CONFLICT_EXIT}
`
