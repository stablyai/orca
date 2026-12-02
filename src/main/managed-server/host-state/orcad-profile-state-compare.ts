import { PROFILE_STATE_DATABASE_FILE_NAME } from '../../../shared/orca-profiles/profile-state-storage-paths'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { PROFILE_STATE_BACKUP_ID_PATTERN } from '../../persistence/profile-state/backup/profile-state-backup-path'

export const ORCAD_PROFILE_BACKUP_PREFIX = `${PROFILE_STATE_DATABASE_FILE_NAME}.backup.`

// Compare the profile directory itself and its direct entries. Nested paths still use plain diff.
export const ORCAD_POSIX_PROFILE_STATE_COMPARE = `
backup_prefix=${quotePosixShell(ORCAD_PROFILE_BACKUP_PREFIX)}
is_profile_backup() {
  case "$1" in "$backup_prefix"*.db) ;; *) return 1;; esac
  backup_id=\${1#"$backup_prefix"}; backup_id=\${backup_id%.db}
  case "$backup_id" in *[!0-9a-f-]*) return 1;; esac
  printf '%s\\n' "$backup_id" | LC_ALL=C grep -Eq ${quotePosixShell(PROFILE_STATE_BACKUP_ID_PATTERN.source)} &&
    [ "\${backup_id%%-*}" -le ${Number.MAX_SAFE_INTEGER} ]
}
compare_profile_state() (
  [ -r "$1" ] && [ -x "$1" ] && [ -r "$2" ] && [ -x "$2" ] || exit 1
  for side in "$1" "$2"; do
    for entry in "$side"/* "$side"/.[!.]* "$side"/..?*; do
      [ -e "$entry" ] || continue
      name=\${entry##*/}; left="$1/$name"; right="$2/$name"
      if [ "$side" = "$2" ] && [ -e "$left" ]; then continue; fi
      if [ "$3" = profiles ] && [ -d "$left" ] && [ -d "$right" ]; then
        compare_profile_state "$left" "$right" profile || exit 1
      elif [ "$3" = profile ] && is_profile_backup "$name" &&
        { [ ! -e "$left" ] || [ -f "$left" ]; } && { [ ! -e "$right" ] || [ -f "$right" ]; }; then
        continue
      else
        { { [ -f "$left" ] && [ -f "$right" ]; } || { [ -d "$left" ] && [ -d "$right" ]; }; } &&
          diff -r "$left" "$right" >/dev/null 2>&1 || exit 1
      fi
    done
  done
);`
