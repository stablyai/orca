import type { ClaudeAccountRemovalInspection } from '../../../../shared/agent-accounts/managed-account-types'
import { CLAUDE_PROFILE_HISTORY_DIRS } from '../setup/claude-profile-history'

const SHARED_SH = [
  'set -u; folder=$1; home=$2; default_home=$3; profiles_root=$4',
  'NL=$(printf "\\n."); NL=${NL%.}',
  'contains() { [ -n "$1" ] && [ -n "$2" ] || return 1; [ "$1" = "$2" ] && return 0; case "$2" in "$1"/*) return 0 ;; esac; return 1; }',
  'overlap() { contains "$1" "$2" || contains "$2" "$1"; }',
  `owned() { case "$1" in *.offset) return 1 ;; ${CLAUDE_PROFILE_HISTORY_DIRS.join('|')}|*.orca-profile-merge|history.jsonl|history.jsonl.orca-profile-merge|history.jsonl.orca-profile-merge-*|history.jsonl.orca-profile-conflict|history.jsonl.orca-profile-conflict-*) return 0 ;; *) return 1 ;; esac; }`,
  '[ -L "$folder" ] || [ -L "$home" ] && exit 2',
  'home_real=$(readlink -f "$home" 2>/dev/null || true)',
  'def_real=$(readlink -f "$default_home" 2>/dev/null || true)',
  'overlap "$home_real" "$def_real" && exit 2',
  'rev_targets=""',
  'add_rev() { [ -n "$1" ] && overlap "$home_real" "$1" && rev_targets="${rev_targets}${1}${NL}"; }',
  'collect_rev() {',
  '  [ -d "$home" ] && [ -n "$home_real" ] || return 0',
  '  owned_names=""',
  '  for e in "$home"/* "$home"/.[!.]* "$home"/..?*; do',
  '    [ -e "$e" ] || [ -L "$e" ] || continue; [ -L "$e" ] && continue; n=${e##*/}',
  '    owned "$n" && owned_names="${owned_names}${n}${NL}"',
  '  done',
  '  [ -n "$owned_names" ] || return 0',
  '  for s in "$default_home" "$profiles_root"/*/home; do',
  '    [ "$s" = "$home" ] && continue; [ -e "$s" ] || [ -L "$s" ] || continue',
  '    sr=$(readlink -f "$s" 2>/dev/null || true); [ -n "$sr" ] || continue',
  '    contains "$sr" "$home_real" && { rev_targets="${sr}${NL}"; return 0; }',
  '    add_rev "$sr"',
  '    old_ifs=$IFS; IFS=$NL; set -f',
  '    for n in $owned_names; do',
  '      sp="$s/$n"',
  '      if [ -L "$sp" ]; then add_rev "$(readlink -f "$sp" 2>/dev/null || true)"',
  '      elif [ -d "$sp" ]; then',
  '        lnks=$(find -P "$sp" -type l 2>/dev/null || true)',
  '        for l in $lnks; do add_rev "$(readlink -f "$l" 2>/dev/null || true)"; done',
  '      fi',
  '    done; set +f; IFS=$old_ifs',
  '  done',
  '}',
  'is_protected() { [ -n "$rev_targets" ] || return 1; old_ifs=$IFS; IFS=$NL; set -f; for t in $rev_targets; do contains "$t" "$1" && { set +f; IFS=$old_ifs; return 0; }; done; set +f; IFS=$old_ifs; return 1; }',
  'has_protected_child() { [ -n "$rev_targets" ] || return 1; old_ifs=$IFS; IFS=$NL; set -f; for t in $rev_targets; do contains "$1" "$t" && { set +f; IFS=$old_ifs; return 0; }; done; set +f; IFS=$old_ifs; return 1; }'
].join('\n')

export const WSL_INSPECT_CLAUDE_REMOVAL_SCRIPT = [
  SHARED_SH,
  '[ -e "$home" ] || { printf "0 0\\n"; exit 0; }; [ -d "$home" ] || exit 2; bytes=0; files=0',
  'collect_rev',
  'measure_dir() {',
  '  if is_protected "$2"; then return 0; fi',
  '  if has_protected_child "$2"; then',
  '    for c in "$1"/* "$1"/.[!.]* "$1"/..?*; do',
  '      [ -e "$c" ] || [ -L "$c" ] || continue; [ -L "$c" ] && continue; cn=${c##*/}; cc="$2/$cn"',
  '      is_protected "$cc" && continue',
  '      if [ -f "$c" ]; then sz=$(stat -c "%s" "$c") || exit 1; bytes=$((bytes + sz)); files=$((files + 1))',
  '      elif [ -d "$c" ]; then measure_dir "$c" "$cc"; fi',
  '    done; return 0',
  '  fi',
  '  t=$({ find -P "$1" -type f -exec stat -c "%s" {} + && printf "OK\\n"; } | awk \'$1=="OK"{ok=1;next}{s+=$1;c+=1} END{if(!ok) exit 1; printf "%.0f %.0f",s+0,c+0}\') || exit 1',
  '  bytes=$((bytes + ${t%% *})); files=$((files + ${t#* }))',
  '}',
  'for e in "$home"/* "$home"/.[!.]* "$home"/..?*; do',
  '  [ -e "$e" ] || [ -L "$e" ] || continue; [ -L "$e" ] && continue; n=${e##*/}; ec="$home_real/$n"',
  '  owned "$n" || continue; is_protected "$ec" && continue',
  '  if [ -f "$e" ]; then',
  '    m=$(stat -c "%h %s" "$e") || exit 1',
  '    [ "${m%% *}" -le 1 ] && { bytes=$((bytes + ${m#* })); files=$((files + 1)); }',
  '  elif [ -d "$e" ]; then measure_dir "$e" "$ec"; fi',
  'done; printf "%s %s\\n" "$bytes" "$files"'
].join('\n')

export const WSL_REMOVE_CLAUDE_ACCOUNT_SCRIPT = [
  SHARED_SH,
  'mode=$5; [ -e "$folder" ] || [ -L "$folder" ] || exit 0',
  'collect_rev',
  'has_quit=0; [ -d "$home" ] && find -P "$home" -maxdepth 0 -quit 2>/dev/null && has_quit=1',
  'has_file() { if [ "$has_quit" = 1 ]; then [ -n "$(find -P "$1" -type f -print -quit 2>/dev/null)" ]; else [ -n "$(find -P "$1" -type f 2>/dev/null | head -n 1)" ]; fi; }',
  'remove_protecting() {',
  '  for c in "$1"/* "$1"/.[!.]* "$1"/..?*; do',
  '    [ -e "$c" ] || [ -L "$c" ] || continue; cn=${c##*/}; cc="$2/$cn"',
  '    if [ -L "$c" ]; then rm -f -- "$c" || exit 1; continue; fi',
  '    is_protected "$cc" && continue',
  '    if [ -d "$c" ] && has_protected_child "$cc"; then remove_protecting "$c" "$cc"; else rm -rf -- "$c" || exit 1; fi',
  '  done; rmdir -- "$1" 2>/dev/null || true',
  '}',
  'for e in "$folder"/* "$folder"/.[!.]* "$folder"/..?*; do',
  '  [ -e "$e" ] || [ -L "$e" ] || continue; [ "$e" = "$home" ] && continue',
  '  rm -rf -- "$e" || exit 1',
  'done',
  'if [ -d "$home" ]; then',
  '  for e in "$home"/* "$home"/.[!.]* "$home"/..?*; do',
  '    [ -e "$e" ] || [ -L "$e" ] || continue; n=${e##*/}; ec="$home_real/$n"',
  '    if [ -L "$e" ]; then rm -f -- "$e" || exit 1; continue; fi',
  '    is_protected "$ec" && continue',
  '    if [ "$mode" = "keep" ] && owned "$n"; then',
  '      if [ -f "$e" ]; then [ "$(stat -c "%h" "$e" 2>/dev/null || echo 1)" -le 1 ] && continue; rm -f -- "$e" || exit 1; continue',
  '      elif [ -d "$e" ]; then has_file "$e" || find -P "$e" -depth -type d -exec rmdir -- {} + 2>/dev/null || true; continue; fi',
  '    fi',
  '    if [ -d "$e" ] && has_protected_child "$ec"; then remove_protecting "$e" "$ec"; else rm -rf -- "$e" || exit 1; fi',
  '  done; rmdir -- "$home" 2>/dev/null || true',
  'fi; rmdir -- "$folder" 2>/dev/null || true'
].join('\n')

export function parseWslClaudeRemovalInspection(
  stdout: string,
  profileHomePath: string
): ClaudeAccountRemovalInspection {
  const match = stdout.trim().match(/^(\d+)\s+(\d+)$/)
  return match
    ? {
        status: 'measured',
        ownHistoryBytes: Number(match[1]),
        ownHistoryFileCount: Number(match[2]),
        profileHomePath
      }
    : { status: 'unavailable', reason: 'Unexpected WSL size output.', profileHomePath }
}
