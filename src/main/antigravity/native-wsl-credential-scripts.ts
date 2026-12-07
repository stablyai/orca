export const WSL_CREDENTIAL_CONFLICT_EXIT = 3
export const WSL_CREDENTIAL_PUBLISHED_CONFLICT_EXIT = 4
export const WSL_CREDENTIAL_UNPUBLISHED_EXIT = 5

// agy inside WSL always uses its file store (it detects WSL like isAntigravityFileStorageHost).
const FILE = '"$HOME/.gemini/antigravity-cli/antigravity-oauth-token"'

// Same safety bar as the host file reader: a private regular file no larger than 64 KiB.
// Shares the guest switch lock when present so concurrent switches never look momentarily absent,
// and heals pre-publish crashes (active.tmp + active.displaced) while retiring post-publish holds
// (active.displaced without active.tmp) so a post-publication logout can never resurrect an old login.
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
        active_tmp="$stage/active.tmp"
        if [ -e "$active" ] || [ -L "$active" ] || [ -e "$active_tmp" ] || [ -L "$active_tmp" ]; then
          if flock -x 9 2>/dev/null; then
            if [ -e "$active" ] || [ -L "$active" ]; then
              if [ ! -e "$f" ] && [ ! -L "$f" ] && [ ! -L "$active_tmp" ] && [ -f "$active_tmp" ] && { [ -L "$active" ] || [ -s "$active" ]; }; then
                if ln -nT -- "$active" "$f" 2>/dev/null; then
                  rm -f -- "$active" "$active_tmp" 2>/dev/null || true
                elif [ -e "$f" ] || [ -L "$f" ]; then
                  if bak=$(mktemp "$stage/recovered.XXXXXX" 2>/dev/null) && mv -f -- "$active" "$bak" 2>/dev/null; then
                    rm -f -- "$active_tmp" 2>/dev/null || true
                  fi
                else
                  echo unsafe; exit 0
                fi
              elif [ ! -L "$active" ] && [ ! -s "$active" ]; then
                rm -f -- "$active" "$active_tmp" 2>/dev/null || true
              else
                if bak=$(mktemp "$stage/recovered.XXXXXX" 2>/dev/null) && mv -f -- "$active" "$bak" 2>/dev/null; then
                  rm -f -- "$active_tmp" 2>/dev/null || true
                fi
              fi
            else
              rm -f -- "$active_tmp" 2>/dev/null || true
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
  rm -f -- "$stage"/tmp.* "$stage/active.tmp.link"
  active="$stage/active.displaced"
  active_tmp="$stage/active.tmp"
  if [ -e "$active" ] || [ -L "$active" ]; then
    if [ ! -e "$f" ] && [ ! -L "$f" ] && [ ! -L "$active_tmp" ] && [ -f "$active_tmp" ] && { [ -L "$active" ] || [ -s "$active" ]; }; then
      if ln -nT -- "$active" "$f" 2>/dev/null; then
        rm -f -- "$active" "$active_tmp"
      elif [ -e "$f" ] || [ -L "$f" ]; then
        bak=$(mktemp "$stage/recovered.XXXXXX")
        mv -f -- "$active" "$bak"
        rm -f -- "$active_tmp"
      else
        exit 1
      fi
    elif [ ! -L "$active" ] && [ ! -s "$active" ]; then
      rm -f -- "$active" "$active_tmp"
    else
      bak=$(mktemp "$stage/recovered.XXXXXX")
      mv -f -- "$active" "$bak"
      rm -f -- "$active_tmp"
    fi
  else
    rm -f -- "$active_tmp"
  fi
elif [ "$expected" != - ]; then
  # Without flock, a SIGKILLed displacement cannot be serialized or healed by read.
  exit 1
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
  if [ -e "$displaced" ] || [ -L "$displaced" ]; then
    if bak=$(mktemp "$stage/conflict.XXXXXX" 2>/dev/null) && mv -f -- "$displaced" "$bak" 2>/dev/null; then
      displaced=
    fi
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
      if safe_file "$displaced" && [ "$(digest "$displaced")" = "$expected" ]; then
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
    elif [ ! -L "$displaced" ] && [ ! -s "$displaced" ]; then
      rm -f -- "$displaced"
      displaced=
    fi
  fi
  if [ -n "$tmp" ] && { [ -z "$displaced" ] || { [ ! -e "$displaced" ] && [ ! -L "$displaced" ]; }; }; then
    rm -f -- "$tmp"
    tmp=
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
if [ "$has_flock" -eq 1 ]; then
  target_tmp="$stage/active.tmp"
  (set -C; : > "$target_tmp") 2>/dev/null || exit 1
  tmp="$target_tmp"
else
  tmp=$(mktemp "$stage/tmp.XXXXXX")
fi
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
    rm -f -- "$tmp"
    tmp=
    exit 0
  fi
  if [ -e "$f" ] || [ -L "$f" ]; then exit ${WSL_CREDENTIAL_CONFLICT_EXIT}; fi
  exit ${WSL_CREDENTIAL_UNPUBLISHED_EXIT}
fi
target="$stage/active.displaced"
(set -C; : > "$target") 2>/dev/null || exit 1
displaced="$target"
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
    # Unlink active.tmp immediately so recovery recognizes post-publish state if SIGKILL hits next.
    rm -f -- "$tmp"
    tmp=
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
