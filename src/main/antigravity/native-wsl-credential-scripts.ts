export const WSL_CREDENTIAL_CONFLICT_EXIT = 3
export const WSL_CREDENTIAL_PUBLISHED_CONFLICT_EXIT = 4
export const WSL_CREDENTIAL_UNPUBLISHED_EXIT = 5

// agy inside WSL always uses its file store (it detects WSL like isAntigravityFileStorageHost).
const FILE = '"$HOME/.gemini/antigravity-cli/antigravity-oauth-token"'

// Same safety bar as the host file reader: a private regular file no larger than 64 KiB.
// Shares the guest switch lock when present so concurrent switches never look momentarily absent,
// and heals or retires an active displaced file left behind if a prior switch was SIGKILLed.
export const WSL_CREDENTIAL_READ_SCRIPT = `
f=${FILE}
stage="\${f%/*}/.orca-wsl-switch"
if [ ! -L "$stage" ] && [ -d "$stage" ] && [ ! -L "$stage/lock" ] && [ -f "$stage/lock" ] && [ -r "$stage/lock" ] && command -v flock >/dev/null 2>&1; then
  sm=$(stat -c %a -- "$stage" 2>/dev/null) || sm=
  case "$sm" in
    *00)
      exec 9<"$stage/lock"
      if flock -s 9 2>/dev/null; then
        active="$stage/active.displaced"
        if [ -e "$active" ] || [ -L "$active" ]; then
          if flock -x 9 2>/dev/null && { [ -e "$active" ] || [ -L "$active" ]; }; then
            if [ ! -e "$f" ] && [ ! -L "$f" ] && { [ -L "$active" ] || [ -s "$active" ]; }; then
              ln -nT -- "$active" "$f" 2>/dev/null && rm -f -- "$active" 2>/dev/null || true
            elif [ ! -L "$active" ] && [ ! -s "$active" ]; then
              rm -f -- "$active" 2>/dev/null || true
            else
              bak=$(mktemp "$stage/recovered.XXXXXX" 2>/dev/null) && mv -f -- "$active" "$bak" 2>/dev/null || true
            fi
          fi
        fi
      fi
      ;;
  esac
fi
if [ -L "$f" ]; then echo unsafe; exit 0; fi
if [ ! -e "$f" ]; then echo missing; exit 0; fi
if [ ! -f "$f" ]; then echo unsafe; exit 0; fi
mode=$(stat -c %a -- "$f") && size=$(stat -c %s -- "$f") || { echo unsafe; exit 0; }
case "$mode" in *00) ;; *) echo unsafe; exit 0 ;; esac
if [ "$size" -gt 65536 ]; then echo unsafe; exit 0; fi
encoded=$(base64 < "$f") || { echo unsafe; exit 0; }
printf 'present:%s\\n' "$encoded" | tr -d '\\n'
`

// Displace-verify-link compare-and-swap inside the guest: agy ignores locks, so the hash
// check must cover the exact file being replaced and publication must refuse to overwrite.
// $1 is the expected file's sha256 (or - for none); $2 is the new credential's sha256.
export const WSL_CREDENTIAL_WRITE_SCRIPT = `
set -eu
command -v sha256sum >/dev/null 2>&1 && command -v stat >/dev/null 2>&1 || exit 1
expected=$1
want=$2
f=${FILE}
dir=\${f%/*}
stage="$dir/.orca-wsl-switch"
digest() {
  out=$(sha256sum < "$1" 2>/dev/null) || return 1
  printf '%s\\n' "\${out%% *}"
}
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
if [ ! -e "$stage" ] && [ ! -L "$stage" ]; then
  if [ "$expected" = - ] && { [ -e "$f" ] || [ -L "$f" ]; }; then exit ${WSL_CREDENTIAL_CONFLICT_EXIT}; fi
  if [ "$expected" != - ] && [ ! -e "$f" ] && [ ! -L "$f" ]; then exit ${WSL_CREDENTIAL_CONFLICT_EXIT}; fi
fi
umask 077
mkdir -p -- "$dir" "$stage"
safe_dir "$stage" || exit 1
has_flock=0
if command -v flock >/dev/null 2>&1; then
  [ ! -L "$stage/lock" ] || exit 1
  exec 9>"$stage/lock"
  if flock -x 9 2>/dev/null; then
    has_flock=1
  fi
fi
if [ "$has_flock" -eq 1 ]; then
  rm -f -- "$stage"/tmp.*
  active="$stage/active.displaced"
  if [ -e "$active" ] || [ -L "$active" ]; then
    if [ ! -e "$f" ] && [ ! -L "$f" ] && { [ -L "$active" ] || [ -s "$active" ]; }; then
      if ln -nT -- "$active" "$f" 2>/dev/null; then
        rm -f -- "$active"
      else
        bak=$(mktemp "$stage/recovered.XXXXXX")
        mv -f -- "$active" "$bak"
      fi
    elif [ ! -L "$active" ] && [ ! -s "$active" ]; then
      rm -f -- "$active"
    else
      bak=$(mktemp "$stage/recovered.XXXXXX")
      mv -f -- "$active" "$bak"
    fi
  fi
fi
current=-
if [ -e "$f" ] || [ -L "$f" ]; then
  safe_file "$f" || exit ${WSL_CREDENTIAL_CONFLICT_EXIT}
  current=$(digest "$f") || exit ${WSL_CREDENTIAL_CONFLICT_EXIT}
fi
[ "$current" = "$expected" ] || exit ${WSL_CREDENTIAL_CONFLICT_EXIT}
tmp=
probe=
displaced=
moved=0
published=0
retire_displaced() {
  if [ "$has_flock" -eq 1 ] && { [ -e "$displaced" ] || [ -L "$displaced" ]; }; then
    bak=$(mktemp "$stage/conflict.XXXXXX" 2>/dev/null) && mv -f -- "$displaced" "$bak" 2>/dev/null || true
  fi
  displaced=
}
restore_displaced() {
  if ln -nT -- "$displaced" "$f" 2>/dev/null; then
    rm -f -- "$displaced"
    displaced=
  else
    retire_displaced
  fi
}
cleanup() {
  trap '' HUP INT TERM QUIT PIPE
  set +e
  if [ "$published" -eq 0 ] && [ -n "$tmp" ] && [ "$f" -ef "$tmp" ]; then
    published=1
  fi
  [ -n "$tmp" ] && rm -f -- "$tmp"
  [ -n "$probe" ] && rm -f -- "$probe"
  if [ -n "$displaced" ]; then
    if [ "$published" -eq 1 ]; then
      if safe_file "$displaced" && [ "$(digest "$displaced")" = "$expected" ]; then
        rm -f -- "$displaced"
        displaced=
      else
        retire_displaced
      fi
    elif [ "$moved" -eq 1 ] || [ -L "$displaced" ] || [ -s "$displaced" ]; then
      restore_displaced
    elif [ ! -L "$displaced" ] && [ ! -s "$displaced" ]; then
      rm -f -- "$displaced"
      displaced=
    fi
  fi
}
on_signal() {
  trap '' HUP INT TERM QUIT PIPE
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
tmp=$(mktemp "$stage/tmp.XXXXXX")
probe="\${tmp}.link"
cat > "$tmp"
[ "$(digest "$tmp")" = "$want" ] || exit 1
ln -nT -- "$tmp" "$probe" 2>/dev/null || exit 1
if [ "$expected" = - ]; then
  printf 'publishing\\n'
  if ln -nT -- "$tmp" "$f" 2>/dev/null || [ "$f" -ef "$tmp" ]; then
    published=1
    exit 0
  fi
  if [ -e "$f" ] || [ -L "$f" ]; then exit ${WSL_CREDENTIAL_CONFLICT_EXIT}; fi
  exit ${WSL_CREDENTIAL_UNPUBLISHED_EXIT}
fi
if [ "$has_flock" -eq 1 ]; then
  target="$stage/active.displaced"
  (set -C; : > "$target") 2>/dev/null || exit 1
  displaced="$target"
else
  displaced=$(mktemp "$stage/displaced.XXXXXX")
fi
if ! mv -f -- "$f" "$displaced" 2>/dev/null; then
  if [ -L "$displaced" ] || [ -s "$displaced" ]; then
    restore_displaced
  else
    rm -f -- "$displaced"
    displaced=
  fi
  if [ ! -e "$f" ] && [ ! -L "$f" ]; then exit ${WSL_CREDENTIAL_CONFLICT_EXIT}; fi
  if [ -d "$f" ] || [ -L "$f" ]; then exit ${WSL_CREDENTIAL_CONFLICT_EXIT}; fi
  exit 1
fi
moved=1
if safe_file "$displaced" && [ "$(digest "$displaced")" = "$expected" ]; then
  printf 'publishing\\n'
  if ln -nT -- "$tmp" "$f" 2>/dev/null || [ "$f" -ef "$tmp" ]; then
    published=1
    if safe_file "$displaced" && [ "$(digest "$displaced")" = "$expected" ]; then
      rm -f -- "$displaced"
      displaced=
      exit 0
    fi
    retire_displaced
    exit ${WSL_CREDENTIAL_PUBLISHED_CONFLICT_EXIT}
  fi
  if [ -e "$f" ] || [ -L "$f" ]; then
    if safe_file "$f" && [ -s "$f" ] && safe_file "$displaced" && [ "$(digest "$displaced")" = "$expected" ]; then
      rm -f -- "$displaced"
      displaced=
    else
      retire_displaced
    fi
    exit ${WSL_CREDENTIAL_CONFLICT_EXIT}
  fi
  restore_displaced
  exit ${WSL_CREDENTIAL_UNPUBLISHED_EXIT}
fi
restore_displaced
exit ${WSL_CREDENTIAL_CONFLICT_EXIT}
`
