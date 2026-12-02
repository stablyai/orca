import { PROFILE_STATE_DATABASE_FILE_NAME } from '../../../shared/orca-profiles/profile-state-storage-paths'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { PROFILE_STATE_BACKUP_ID_PATTERN } from '../../persistence/profile-state/backup/profile-state-backup-path'

export const ORCAD_PROFILE_BACKUP_PREFIX = `${PROFILE_STATE_DATABASE_FILE_NAME}.backup.`

// Older awk implementations do not recognize interval expressions.
const awkBackupIdPattern = PROFILE_STATE_BACKUP_ID_PATTERN.source.replace(
  /(\[[^\]]+\])\{(\d+)\}/g,
  (_, characterClass: string, count: string) => characterClass.repeat(Number(count))
)

export const ORCAD_POSIX_PROFILE_STATE_COMPARE = `
compare_profile_state() (
  status=0
  changes=$(LC_ALL=C diff -rq "$1" "$2" 2>&1) || status=$?
  if [ "$status" -eq 0 ]; then [ -z "$changes" ]; exit; fi
  [ "$status" -eq 1 ] && [ -n "$changes" ] || exit 1
  backups=$(printf '%s\\n' "$changes" |
    live_profiles="$1" backup_prefix=${quotePosixShell(ORCAD_PROFILE_BACKUP_PREFIX)} \\
    id_pattern=${quotePosixShell(awkBackupIdPattern)} LC_ALL=C awk '
      BEGIN {
        origin = "Only in " ENVIRON["live_profiles"] "/"
        prefix = ENVIRON["backup_prefix"]
      }
      index($0, origin) != 1 { exit 1 }
      {
        entry = substr($0, length(origin) + 1)
        separator = index(entry, ": ")
        if (!separator) exit 1
        profile = substr(entry, 1, separator - 1)
        name = substr(entry, separator + 2)
        if (profile == "" || profile == "." || profile == ".." || index(profile, "/")) exit 1
        if (index(name, prefix) != 1 || name !~ /\\.db$/) exit 1
        id = substr(name, length(prefix) + 1, length(name) - length(prefix) - 3)
        if (id !~ ENVIRON["id_pattern"] || id + 0 > ${Number.MAX_SAFE_INTEGER}) exit 1
        print profile "/" name
      }
    ') || exit 1
  # diff does not escape newlines in paths.
  newline='
'
  ambiguous=$(find "$1" "$2" -name "*$newline*" -print -quit) &&
    [ -z "$ambiguous" ] || exit 1
  printf '%s\\n' "$backups" | while IFS= read -r relative; do
    [ -f "$1/$relative" ] && [ ! -e "$2/$relative" ] || exit 1
  done
);`
