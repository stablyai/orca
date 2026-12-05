import type { ClaudeAccountRemovalInspection } from '../../../../shared/agent-accounts/managed-account-types'
import { CLAUDE_PROFILE_HISTORY_DIRS } from '../setup/claude-profile-history'

const SHARED_SH = [
  'set -u; folder=$1; home=$2; default_home=$3; profiles_root=$4',
  'overlap() { [ -n "$1" ] && [ -n "$2" ] || return 1; [ "$1" = "$2" ] && return 0; case "$1" in "$2"/*) return 0 ;; esac; case "$2" in "$1"/*) return 0 ;; esac; return 1; }',
  `owned() { case "$1" in *.offset) return 1 ;; ${CLAUDE_PROFILE_HISTORY_DIRS.join('|')}|*.orca-profile-merge|history.jsonl|history.jsonl.orca-profile-merge|history.jsonl.orca-profile-merge-*|history.jsonl.orca-profile-conflict|history.jsonl.orca-profile-conflict-*) return 0 ;; *) return 1 ;; esac; }`,
  'rev_shared() {',
  '  er=$(readlink -f "$1" 2>/dev/null || true); [ -n "$er" ] || return 1',
  '  for s in "$default_home" "$profiles_root"/*/home; do',
  '    [ "$s" = "$home" ] && continue; [ -e "$s" ] || [ -L "$s" ] || continue',
  '    sr=$(readlink -f "$s" 2>/dev/null || true); overlap "$er" "$sr" && return 0',
  '    ser=$(readlink -f "$s/$2" 2>/dev/null || true); overlap "$er" "$ser" && return 0',
  '  done; return 1',
  '}',
  '[ -L "$folder" ] || [ -L "$home" ] && exit 2',
  'overlap "$(readlink -f "$home" 2>/dev/null || true)" "$(readlink -f "$default_home" 2>/dev/null || true)" && exit 2'
].join('\n')

export const WSL_INSPECT_CLAUDE_REMOVAL_SCRIPT = [
  SHARED_SH,
  '[ -e "$home" ] || { printf "0 0\\n"; exit 0; }; [ -d "$home" ] || exit 2; bytes=0; files=0',
  'for e in "$home"/* "$home"/.[!.]* "$home"/..?*; do',
  '  [ -e "$e" ] || [ -L "$e" ] || continue; [ -L "$e" ] && continue; n=${e##*/}',
  '  owned "$n" || continue; rev_shared "$e" "$n" && continue',
  '  if [ -f "$e" ]; then',
  '    m=$(stat -c "%h %s" "$e") || exit 1',
  '    [ "${m%% *}" -le 1 ] && { bytes=$((bytes + ${m#* })); files=$((files + 1)); }',
  '  elif [ -d "$e" ]; then',
  '    out=$(find -P "$e" -type f -exec stat -c "%s" {} +) || exit 1',
  '    if [ -n "$out" ]; then',
  '      t=$(printf "%s\\n" "$out" | awk \'{s+=$1;c+=1} END{printf "%.0f %.0f",s+0,c+0}\') || exit 1',
  '      bytes=$((bytes + ${t%% *})); files=$((files + ${t#* }))',
  '    fi',
  '  fi',
  'done; printf "%s %s\\n" "$bytes" "$files"'
].join('\n')

export const WSL_REMOVE_CLAUDE_ACCOUNT_SCRIPT = [
  SHARED_SH,
  'mode=$5; [ -e "$folder" ] || [ -L "$folder" ] || exit 0',
  'for e in "$folder"/* "$folder"/.[!.]* "$folder"/..?*; do',
  '  [ -e "$e" ] || [ -L "$e" ] || continue; [ "$e" = "$home" ] && continue',
  '  rm -rf -- "$e" || { [ "$mode" = "delete" ] && exit 1; }',
  'done',
  'if [ -d "$home" ]; then',
  '  for e in "$home"/* "$home"/.[!.]* "$home"/..?*; do',
  '    [ -e "$e" ] || [ -L "$e" ] || continue; n=${e##*/}',
  '    if [ -L "$e" ]; then rm -f -- "$e" || { [ "$mode" = "delete" ] && exit 1; }; continue; fi',
  '    rev_shared "$e" "$n" && continue',
  '    if [ "$mode" = "keep" ] && owned "$n"; then',
  '      if [ -f "$e" ]; then [ "$(stat -c "%h" "$e" 2>/dev/null || echo 1)" -le 1 ] && continue',
  '      elif [ -d "$e" ]; then found=$(find -P "$e" -type f) || continue; [ -n "$found" ] && continue; fi',
  '    fi',
  '    rm -rf -- "$e" || { [ "$mode" = "delete" ] && exit 1; }',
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
