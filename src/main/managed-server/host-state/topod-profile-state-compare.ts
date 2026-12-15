import { PROFILE_STATE_DATABASE_FILE_NAME } from '../../../shared/topo-profiles/profile-state-storage-paths'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { PROFILE_STATE_BACKUP_ID_PATTERN } from '../../persistence/profile-state/backup/profile-state-backup-path'

export const TOPOD_PROFILE_BACKUP_PREFIX = `${PROFILE_STATE_DATABASE_FILE_NAME}.backup.`

/** The backup id's `<n>-<uuid>` as shell globs; refuses a pattern this no longer describes. */
function backupIdGlobs(): { uuid: string } {
  const match = /^\^\(\[1-9\]\[0-9\]\*\)-\(([^()]+)\)\$$/.exec(
    PROFILE_STATE_BACKUP_ID_PATTERN.source
  )
  const uuid = match?.[1].replace(
    /(\[[^\]]+\])\{(\d+)\}/g,
    (_, characterClass: string, count: string) => characterClass.repeat(Number(count))
  )
  if (!uuid || !/^(?:\[[0-9a-f-]+\]|[0-9a-f-])+$/.test(uuid)) {
    throw new Error('profile-state backup ids no longer match the host compare globs')
  }
  return { uuid }
}

<<<<<<< HEAD:src/main/managed-server/host-state/topod-profile-state-compare.ts
export const TOPOD_POSIX_PROFILE_STATE_COMPARE = `
=======
const BACKUP_ID = backupIdGlobs()

// Builtins only: this guards rollback and incumbent recovery, and minimal distros ship no awk (#65477).
export const ORCAD_POSIX_PROFILE_STATE_COMPARE = `
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32:src/main/managed-server/host-state/orcad-profile-state-compare.ts
compare_profile_state() (
  # Byte-wise globs, as awk ran under LC_ALL=C.
  LC_ALL=C; export LC_ALL
  status=0
  changes=$(LC_ALL=C diff -rq "$1" "$2" 2>&1) || status=$?
  if [ "$status" -eq 0 ]; then [ -z "$changes" ]; exit; fi
  [ "$status" -eq 1 ] && [ -n "$changes" ] || exit 1
<<<<<<< HEAD:src/main/managed-server/host-state/topod-profile-state-compare.ts
  backups=$(printf '%s\\n' "$changes" |
    live_profiles="$1" backup_prefix=${quotePosixShell(TOPOD_PROFILE_BACKUP_PREFIX)} \\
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
=======
  origin="Only in $1/"
  prefix=${quotePosixShell(ORCAD_PROFILE_BACKUP_PREFIX)}
  backups=$(printf '%s\\n' "$changes" | while IFS= read -r line; do
    case "$line" in ("$origin"*) ;; (*) exit 1;; esac
    entry=\${line#"$origin"}
    case "$entry" in (*": "*) ;; (*) exit 1;; esac
    profile=\${entry%%": "*}
    name=\${entry#*": "}
    case "$profile" in ("" | . | .. | */*) exit 1;; esac
    case "$name" in ("$prefix"*.db) ;; (*) exit 1;; esac
    id=\${name#"$prefix"}
    id=\${id%.db}
    number=\${id%%-*}
    case "$number" in ("" | 0* | *[!0-9]*) exit 1;; esac
    case "\${id#*-}" in (${BACKUP_ID.uuid}) ;; (*) exit 1;; esac
    [ "\${#number}" -le ${String(Number.MAX_SAFE_INTEGER).length} ] && [ "$number" -le ${Number.MAX_SAFE_INTEGER} ] || exit 1
    printf '%s\\n' "$profile/$name"
  done) || exit 1
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32:src/main/managed-server/host-state/orcad-profile-state-compare.ts
  # diff does not escape newlines in paths.
  newline='
'
  ambiguous=$(find "$1" "$2" -name "*$newline*" -print -quit) &&
    [ -z "$ambiguous" ] || exit 1
  printf '%s\\n' "$backups" | while IFS= read -r relative; do
    [ -f "$1/$relative" ] && [ ! -e "$2/$relative" ] || exit 1
  done
);`
