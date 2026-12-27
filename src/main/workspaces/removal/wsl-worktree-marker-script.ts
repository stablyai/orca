import {
  MAX_GITFILE_BYTES,
  parseGitdirMarkerPayload
} from '#shared/git/metadata/gitdir-marker-payload'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import type {
  CheckoutMarkerState,
  RemoveLocalWorktreeMarkerOptions
} from './local-worktree-filesystem'

const WSL_MARKER_LINE_BYTES = 8192

function readMarkerLine(file: string): string {
  // Numeric bytes keep NUL visible across shells. Git strips trailing CRs before using the path.
  const bytes = `LC_ALL=C od -An -v -tu1 -N ${MAX_GITFILE_BYTES} -- ${file}`
  const firstLine = [
    '$1 == "ok" { ok=1; next }',
    '{ for (i=1; i<=NF; i++) {',
    'if ($i==10) { ok=1; exit }',
    'if ($i==0 || (++n>limit && $i!=13)) { bad=ok=1; exit }',
    'if (n<=limit) line=line sprintf("%c",$i)',
    '} }',
    'END { if (!ok) exit 4; if (!bad) printf "%s",line }'
  ].join(' ')
  return `orca_line=$({ ${bytes} && echo ok; } | LC_ALL=C awk -v limit=${WSL_MARKER_LINE_BYTES} '${firstLine}')`
}

export function wslCheckoutMetadataRead(target: string): string {
  const stat = `LC_ALL=C stat -Lc '%F#%d:%i#%z#%s' -- ${target}`
  // Only the first lookup can prove a missing backlink.
  return [
    `orca_meta=$(${stat}) || exit $?`,
    "case \"$orca_meta\" in 'regular file#'*|'regular empty file#'*) ;; *) exit 4 ;; esac",
    `[ "\${orca_meta##*#}" -le ${MAX_GITFILE_BYTES} ]`,
    `LC_ALL=C head -c ${MAX_GITFILE_BYTES} -- ${target}`,
    `[ "$orca_meta" = "$(${stat})" ] || exit 4`
  ].join(' && ')
}

const PARSE_ORCA_GITDIR_LINE = [
  readMarkerLine('./.git'),
  // Shell patterns stall on long runs of padding.
  'case "$orca_line" in [Gg][Ii][Tt][Dd][Ii][Rr]:*) orca_gitdir=$(printf \'%s\\n\' "${orca_line#*:}" | LC_ALL=C sed \'s/^[[:space:]]*//;s/\\([^[:space:]]\\)[[:space:]]*$/\\1/\') ;; *) orca_gitdir="" ;; esac'
].join(' && ')

const CHECK_MARKER_UNCHANGED =
  '[ "$(LC_ALL=C stat -c "%F#%d:%i#%z#%s" -- ./.git)" = "$orca_seen" ] || exit 4;'

const VERIFY_MARKER_BATCH_AND_RM = quotePosixShell(
  [
    'orca_t=$1; orca_rm=$2; orca_mid=$3; orca_sgd=$4; shift 4;',
    '[ "$(LC_ALL=C stat -c \'%F#%d:%i\' -- "$orca_t" 2>/dev/null)" = "$orca_rm" ] || exit 4;',
    '[ "$(LC_ALL=C stat -c \'%F#%d:%i\' -- . 2>/dev/null)" = "$orca_rm" ] || exit 4;',
    "if orca_m=$(LC_ALL=C stat -c '%F#%d:%i#%z#%s' -- ./.git 2>&1); then",
    "case \"$orca_m\" in 'regular file#'*|'regular empty file#'*) ;; *) exit 4 ;; esac;",
    `[ "\${orca_m##*#}" -le ${MAX_GITFILE_BYTES} ] || exit 4;`,
    'orca_seen=$orca_m; orca_m=${orca_m%#*#*};',
    '[ "${orca_m#*#}" = "$orca_mid" ] || exit 4;',
    `${PARSE_ORCA_GITDIR_LINE} || exit 4;`,
    '[ "$orca_gitdir" = "$orca_sgd" ] || exit 4;',
    CHECK_MARKER_UNCHANGED,
    'LC_ALL=C exec rm -rf -- "$@";',
    "else case \"$orca_m\" in *': No such file or directory'|*': Not a directory') exit 0 ;; *) printf '%s\\n' \"$orca_m\" >&2; exit 1 ;; esac; fi"
  ].join(' ')
)

const VERIFY_MARKERLESS_BATCH_AND_RM = quotePosixShell(
  [
    'orca_t=$1; orca_rm=$2; shift 2;',
    '[ "$(LC_ALL=C stat -c \'%F#%d:%i\' -- "$orca_t" 2>/dev/null)" = "$orca_rm" ] || exit 4;',
    '[ "$(LC_ALL=C stat -c \'%F#%d:%i\' -- . 2>/dev/null)" = "$orca_rm" ] || exit 4;',
    "if LC_ALL=C stat -c '%F' -- ./.git >/dev/null 2>&1; then exit 4; fi;",
    'LC_ALL=C exec rm -rf -- "$@"'
  ].join(' ')
)

// Pin the sweep to a subshell cwd verified against orca_root_meta, re-verify before each rm batch, and exit the subshell before rmdir (#16463).
export function buildWslMarkerLastScript(
  target: string,
  {
    expectedMarker,
    forbidAnyMarker = false,
    expectedRoot,
    requireMarker = false
  }: RemoveLocalWorktreeMarkerOptions
): string {
  const expectedClause = forbidAnyMarker
    ? ' || true'
    : expectedMarker !== undefined
      ? ` || [ "$orca_gitdir#$orca_marker_ino" != ${quotePosixShell(expectedMarker)} ]`
      : ''
  const expectedRootClause =
    expectedRoot !== undefined
      ? `if [ "\${orca_root_meta#*#}" != ${quotePosixShell(expectedRoot)} ]; then exit 4; fi;`
      : ''
  const markerlessBranch = requireMarker
    ? "if LC_ALL=C stat -c '%F' -- ./.git >/dev/null 2>&1; then exit 4; fi;"
    : [
        "if LC_ALL=C stat -c '%F' -- ./.git >/dev/null 2>&1; then exit 4; fi &&",
        `orca_find_status=0; LC_ALL=C find -P . -mindepth 1 -maxdepth 1 ! -name .git -exec sh -c ${VERIFY_MARKERLESS_BATCH_AND_RM} sh "$orca_target" "$orca_root_meta" {} + || orca_find_status=$?;`,
        'orca_cur_root=$(LC_ALL=C stat -c \'%F#%d:%i\' -- "$orca_target") || exit $? &&',
        'case "$orca_cur_root" in \'directory#\'*) ;; *) echo "Refusing to delete non-directory worktree path" >&2; exit 3 ;; esac &&',
        'if [ "$orca_cur_root" != "$orca_root_meta" ]; then exit 4; fi &&',
        "if orca_after=$(LC_ALL=C stat -c '%F' -- ./.git 2>&1); then exit 4;",
        'else case "$orca_after" in *\': No such file or directory\'|*\': Not a directory\') if [ "$orca_find_status" -ne 0 ]; then exit "$orca_find_status"; fi ;; *) printf \'%s\\n\' "$orca_after" >&2; exit 1 ;; esac; fi;'
      ].join(' ')
  return [
    `orca_target=${target};`,
    'orca_root_meta=$(LC_ALL=C stat -c \'%F#%d:%i\' -- "$orca_target") || exit $?;',
    'case "$orca_root_meta" in \'directory#\'*) ;; *) echo "Refusing to delete non-directory worktree path" >&2; exit 3 ;; esac;',
    expectedRootClause,
    '( cd -P -- "$orca_target" || exit $?;',
    "orca_pwd_meta=$(LC_ALL=C stat -c '%F#%d:%i' -- .) || exit $?;",
    'if [ "$orca_pwd_meta" != "$orca_root_meta" ]; then exit 4; fi;',
    "if orca_meta=$(LC_ALL=C stat -c '%F#%d:%i#%i#%z#%s' -- ./.git 2>&1); then orca_has_git=1;",
    "else case \"$orca_meta\" in *': No such file or directory'|*': Not a directory') orca_has_git=0 ;; *) printf '%s\\n' \"$orca_meta\" >&2; exit 1 ;; esac; fi;",
    'if [ "$orca_has_git" = 1 ]; then',
    "case \"$orca_meta\" in 'regular file#'*|'regular empty file#'*) ;; *) exit 4 ;; esac &&",
    `[ "\${orca_meta##*#}" -le ${MAX_GITFILE_BYTES} ] || exit 4;`,
    'orca_meta=${orca_meta%#*#*};',
    'orca_rest=${orca_meta#*#} && orca_marker_id=${orca_rest%#*} && orca_marker_ino=${orca_rest#*#} &&',
    `${PARSE_ORCA_GITDIR_LINE} || exit 4;`,
    `if [ -z "$orca_gitdir" ]${expectedClause}; then exit 4; fi &&`,
    'orca_saved_gitdir=$orca_gitdir &&',
    `orca_find_status=0; if [ -n "$(LC_ALL=C find -P . -mindepth 1 -maxdepth 1 -name .git -print)" ]; then LC_ALL=C find -P . -mindepth 1 -maxdepth 1 ! -name .git -exec sh -c ${VERIFY_MARKER_BATCH_AND_RM} sh "$orca_target" "$orca_root_meta" "$orca_marker_id" "$orca_saved_gitdir" {} + || orca_find_status=$?; else LC_ALL=C find -P . -mindepth 1 -maxdepth 1 \\( ! -iname .git -o ! -samefile ./.git \\) -exec sh -c ${VERIFY_MARKER_BATCH_AND_RM} sh "$orca_target" "$orca_root_meta" "$orca_marker_id" "$orca_saved_gitdir" {} + || orca_find_status=$?; fi;`,
    'orca_cur_root=$(LC_ALL=C stat -c \'%F#%d:%i\' -- "$orca_target") || exit $? &&',
    'case "$orca_cur_root" in \'directory#\'*) ;; *) echo "Refusing to delete non-directory worktree path" >&2; exit 3 ;; esac &&',
    'if [ "$orca_cur_root" != "$orca_root_meta" ]; then exit 4; fi &&',
    "if orca_after=$(LC_ALL=C stat -c '%F#%d:%i#%z#%s' -- ./.git 2>&1); then",
    "case \"$orca_after\" in 'regular file#'*|'regular empty file#'*) ;; *) exit 4 ;; esac &&",
    `[ "\${orca_after##*#}" -le ${MAX_GITFILE_BYTES} ] || exit 4;`,
    'orca_seen=$orca_after; orca_after=${orca_after%#*#*};',
    'if [ "${orca_after#*#}" != "$orca_marker_id" ]; then exit 4; fi &&',
    `${PARSE_ORCA_GITDIR_LINE} || exit 4;`,
    'if [ "$orca_gitdir" != "$orca_saved_gitdir" ]; then exit 4; fi &&',
    CHECK_MARKER_UNCHANGED,
    'if [ "$orca_find_status" -ne 0 ]; then exit "$orca_find_status"; fi &&',
    'LC_ALL=C rm -f -- ./.git;',
    'else case "$orca_after" in *\': No such file or directory\'|*\': Not a directory\') if [ "$orca_find_status" -ne 0 ]; then exit "$orca_find_status"; fi ;; *) printf \'%s\\n\' "$orca_after" >&2; exit 1 ;; esac; fi;',
    'else',
    markerlessBranch,
    'fi ) || exit $?;',
    'orca_cur_root=$(LC_ALL=C stat -c \'%F#%d:%i\' -- "$orca_target") || exit $?;',
    'case "$orca_cur_root" in \'directory#\'*) ;; *) echo "Refusing to delete non-directory worktree path" >&2; exit 3 ;; esac;',
    'if [ "$orca_cur_root" != "$orca_root_meta" ]; then exit 4; fi;',
    'if ! LC_ALL=C rmdir -- "$orca_target"; then',
    'if LC_ALL=C stat -c \'%F\' -- "$orca_target/.git" >/dev/null 2>&1; then exit 4; fi;',
    'orca_after_root=$(LC_ALL=C stat -c \'%F#%d:%i\' -- "$orca_target" 2>/dev/null || true);',
    'if [ -n "$orca_after_root" ] && [ "$orca_after_root" != "$orca_root_meta" ]; then exit 4; fi;',
    'if [ -n "$(LC_ALL=C ls -A -- "$orca_target" 2>/dev/null)" ]; then exit 5; fi;',
    'exit 1;',
    'fi'
  ]
    .filter(Boolean)
    .join(' ')
}

const VERIFY_ADMIN_BACKLINK = [
  'orca_file="$orca_admin/gitdir" &&',
  '[ -f "$orca_file" ] && [ ! -L "$orca_file" ] && [ "$(stat -c "%s" -- "$orca_file")" -le 4096 ] &&',
  'orca_back=$(head -n 1 -- "$orca_file") &&',
  'case "$orca_back" in /*) ;; *) orca_back="$orca_admin/$orca_back" ;; esac &&',
  '[ "${orca_back##*/}" = .git ] &&',
  '[ "${orca_git%/*}" -ef "${orca_back%/*}" ] &&'
]

// An archive hook can restore a git-annex symlink. Only this checkout's own admin directory qualifies.
export const wslArchiveSymlinkMarker = [
  "'symbolic link#'*)",
  'orca_admin=$(CDPATH= cd -P -- "$orca_git" && pwd -P) &&',
  'orca_id=$(stat -c "%d:%i" -- "$orca_admin") &&',
  ...VERIFY_ADMIN_BACKLINK,
  '[ "$(LC_ALL=C stat -c "%F#%d:%i#%i#%z#%s" -- "$orca_git")" = "$orca_meta" ] &&',
  '[ "$(stat -Lc "%d:%i" -- "$orca_git")" = "$orca_id" ] &&',
  'printf "file:symlink:%s\\ngitdir: %s\\n" "$orca_id" "$orca_admin" || printf "other\\n" ;;'
].join(' ')

export function wslAdminIdentityScript(target: string, gitdir: string): string {
  return [
    `CDPATH= cd -P -- ${target}`,
    `orca_admin=$(CDPATH= cd -P -- ${quotePosixShell(gitdir)} && pwd -P)`,
    'orca_id=$(stat -c "%d:%i" -- "$orca_admin")',
    'printf "%s#symlink:%s\\n" "$orca_admin" "$orca_id"'
  ].join(' && ')
}

export const WSL_MARKER_READ_EXIT_1 = 7
export const WSL_MARKER_READ_EXIT_OTHER = 8

export function parseWslCheckoutMarkerOutput(stdout: string): CheckoutMarkerState {
  const newline = stdout.indexOf('\n')
  const header = (newline === -1 ? stdout : stdout.slice(0, newline)).replace(/\r$/, '')
  if (header === 'absent') {
    return { kind: 'absent' }
  }
  if (!header.startsWith('file:')) {
    return { kind: 'other' }
  }
  const ino = header.slice('file:'.length).trim()
  const rest = newline === -1 ? '' : stdout.slice(newline + 1)
  const gitdir = parseGitdirMarkerPayload(rest)
  return ino && gitdir ? { kind: 'file', identity: `${gitdir}#${ino}` } : { kind: 'other' }
}

export function wslCheckoutMarkerReadBody(recognizeAnnexLink = false): string {
  return [
    'orca_meta=$(LC_ALL=C stat -c \'%F#%d:%i#%i#%z#%s\' -- "$orca_git") &&',
    'case "$orca_meta" in',
    ...(recognizeAnnexLink ? [wslArchiveSymlinkMarker] : []),
    "'regular file#'*|'regular empty file#'*)",
    `if [ "\${orca_meta##*#}" -gt ${MAX_GITFILE_BYTES} ]; then printf 'other\\n'; else`,
    'orca_rest=${orca_meta#*#};',
    'orca_rest=${orca_rest%#*#*};',
    'orca_ino=${orca_rest#*#};',
    `${readMarkerLine('"$orca_git"')} &&`,
    'orca_after=$(LC_ALL=C stat -c \'%F#%d:%i#%i#%z#%s\' -- "$orca_git" || exit 4) &&',
    'if [ "$orca_after" = "$orca_meta" ]; then printf \'file:%s\\n%s\\n\' "$orca_ino" "$orca_line"; else printf \'other\\n\'; fi; fi ;;',
    "*) printf 'other\\n' ;;",
    'esac'
  ].join(' ')
}

export function wslUnlockedWorktreeScript(
  repo: string,
  checkout: string,
  gitdir: string,
  common?: string,
  options?: { includeMarker?: boolean; recognizeAnnexLink?: boolean }
): string {
  const unlockedBranch = options?.includeMarker
    ? [
        "printf 'unlocked\\n';",
        `{ ${wslCheckoutMarkerReadBody(options.recognizeAnnexLink)}; } || { orca_rc=$?; [ "$orca_rc" -eq 1 ] && exit ${WSL_MARKER_READ_EXIT_1}; exit ${WSL_MARKER_READ_EXIT_OTHER}; }`
      ].join(' ')
    : 'printf unlocked'
  return [
    `orca_worktrees=${common ?? `${repo}/.git`}/worktrees;`,
    // Resolve bare, linked and separate Git directories inside the same WSL invocation.
    'if [ ! -d "$orca_worktrees" ]; then',
    `CDPATH= cd -P -- ${repo} &&`,
    'orca_common=$(unset GIT_DIR GIT_COMMON_DIR GIT_WORK_TREE; git rev-parse --git-common-dir) || { printf resolve-common; exit 0; };',
    '[ -n "$orca_common" ] &&',
    'orca_worktrees=$(CDPATH= cd -P -- "$orca_common/worktrees" && pwd -P) || exit 1; fi;',
    `orca_git=${checkout}/.git &&`,
    `orca_admin=$(CDPATH= cd -P -- ${checkout} && CDPATH= cd -P -- ${quotePosixShell(gitdir)} && pwd -P) &&`,
    '[ "${orca_admin%/*}" -ef "$orca_worktrees" ] &&',
    ...VERIFY_ADMIN_BACKLINK,
    'if orca_lock=$(LC_ALL=C stat -c %F -- "$orca_admin/locked" 2>&1); then printf locked; exit 0; fi || exit 1;',
    `case "$orca_lock" in *': No such file or directory') ${unlockedBranch} ;; *) exit 1 ;; esac`
  ].join(' ')
}
