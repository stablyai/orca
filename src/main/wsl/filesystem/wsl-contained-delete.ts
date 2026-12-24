import { posix } from 'node:path'
import type { WslUncPathInfo as WslPathInfo } from '../../../shared/file-access/wsl-paths'

export const LAST_TARGET_ABSENT = 'ORCA_WSL_DELETE_LAST_ABSENT'
const REJECTION_PREFIX = 'ORCA_WSL_DELETE_REJECT:'

export type WslDeleteRejection = 'path-outside-known-roots' | 'unexpected-target-kind'

export const WSL_CONTAINED_DELETE_SCRIPT = String.raw`
export LC_ALL=C
reject() { printf '${REJECTION_PREFIX}%s\n' "$1" >&2; exit 65; }
missing_entry() { [ -x . ] || reject inspection; [ ! -e "./$1" ] && [ ! -L "./$1" ]; }
remove_leaf() {
  if [ "$expected_kind" = directory ]; then rm -r -- "$leaf_path"; else rm -- "$leaf_path"; fi
}
run_pass() {
  mode=$1; shift
  found_any=0
  witness_seen=0
  witness_found=0
  while [ "$#" -gt 0 ]; do
    expected_kind=$1; root_count=$2; shift 2
    is_witness=0
    case "$expected_kind" in 'witness file'|'witness chunk-dir') is_witness=1; witness_seen=1 ;; esac
    if [ "$mode" = delete ] && [ "$is_witness" -eq 1 ]; then
      shift "$root_count"
      rel_count=$1; shift
      shift "$rel_count"
      continue
    fi
    last_absent=1
    cd -P -- / || reject inspection
    skip=0
    while [ "$root_count" -gt 0 ]; do
      c=$1; shift; root_count=$((root_count - 1))
      [ "$skip" -eq 1 ] && continue
      s=$(stat -Lc '%d:%i:%F' -- "/proc/self/cwd/$c" 2>/dev/null) || { missing_entry "$c" && { skip=1; continue; }; reject inspection; }
      [ "$(printf '%s' "$s" | cut -d: -f3-)" = directory ] || reject inspection
      id=$(printf '%s' "$s" | cut -d: -f1-2)
      cd -P -- "/proc/self/cwd/$c" || reject inspection
      [ "$(stat -Lc '%d:%i' -- . 2>/dev/null)" = "$id" ] || reject race
    done
    if [ "$skip" -eq 0 ]; then
      root_physical=$(pwd -P) || reject inspection
      [ "$root_physical" != / ] || reject containment
      exec 3< . || reject inspection
    fi
    rel_count=$1; shift
    while [ "$rel_count" -gt 1 ]; do
      c=$1; shift; rel_count=$((rel_count - 1))
      [ "$skip" -eq 1 ] && continue
      s=$(stat -c '%d:%i:%F' -- "/proc/self/fd/3/$c" 2>/dev/null) || { exec 3<&-; missing_entry "$c" && { skip=1; continue; }; reject inspection; }
      [ "$(printf '%s' "$s" | cut -d: -f3-)" = directory ] || reject symlink
      id=$(printf '%s' "$s" | cut -d: -f1-2)
      cd -P -- "/proc/self/fd/3/$c" || reject inspection
      [ "$(stat -Lc '%d:%i' -- . 2>/dev/null)" = "$id" ] || reject race
      cur=$(pwd -P) || reject inspection
      case "$cur/" in "$root_physical/"*) ;; *) reject containment ;; esac
      exec 3<&-; exec 3< . || reject inspection
    done
    [ "$rel_count" -eq 1 ] || reject containment
    leaf=$1; shift
    if [ "$skip" -eq 1 ]; then
      continue
    fi
    leaf_path=/proc/self/fd/3/$leaf
    s=$(stat -c '%d:%i:%F' -- "$leaf_path" 2>/dev/null) || {
      exec 3<&-
      missing_entry "$leaf" && continue
      reject inspection
    }
    case "$expected_kind:$(printf '%s' "$s" | cut -d: -f3-)" in
      'directory:directory'|'regular file:regular file'|'regular file:regular empty file'|'witness file:regular file'|'witness file:regular empty file'|'witness chunk-dir:directory') ;;
      *) reject kind ;;
    esac
    if [ "$expected_kind" = 'witness file' ]; then
      witness_found=1
    elif [ "$expected_kind" = 'witness chunk-dir' ]; then
      id=$(printf '%s' "$s" | cut -d: -f1-2)
      cd -P -- "$leaf_path" || reject inspection
      [ "$(stat -Lc '%d:%i' -- . 2>/dev/null)" = "$id" ] || reject race
      cur=$(pwd -P) || reject inspection
      case "$cur/" in "$root_physical/"*) ;; *) reject containment ;; esac
      for chunk in ./*.[jJ][sS][oO][nN][lL] ./.*.[jJ][sS][oO][nN][lL]; do
        [ -e "$chunk" ] || [ -L "$chunk" ] || continue
        cs=$(stat -c '%F' -- "$chunk" 2>/dev/null) || reject inspection
        case "$cs" in 'regular file'|'regular empty file') witness_found=1 ;; *) reject kind ;; esac
      done
    else
      found_any=1
      if [ "$mode" = delete ]; then
        # A concurrent delete can win after stat. Do not let rm -f turn that into a second removal.
        if remove_leaf </dev/null; then last_absent=0; else missing_entry "$leaf" || exit 1; fi
      fi
    fi
    exec 3<&-
  done
  if [ "$mode" = delete ] && [ "$last_absent" = 1 ]; then
    printf '\n%s\n' '${LAST_TARGET_ABSENT}' >&2
  fi
  if [ "$mode" = check ] && [ "$found_any" -eq 1 ] && [ "$witness_seen" -eq 1 ] && [ "$witness_found" -eq 0 ]; then
    reject kind
  fi
}
if [ "$1" = batch ]; then shift; run_pass check "$@"; run_pass delete "$@"; else run_pass delete "$@"; fi
`

export type WslContainedDeleteTarget = {
  target: WslPathInfo
  approvedRoots: readonly string[]
  recursive: boolean
  // Verify presence as a contained regular file without unlinking it.
  witnessOnly?: boolean
}

/** Validate all targets before unlinking any when deleting multiple paths in one WSL distro. */
export function containedBatchDeleteCommand(
  entries: readonly WslContainedDeleteTarget[],
  parsePath: (path: string) => WslPathInfo | null
): string[] | null {
  if (entries.length === 0) {
    return null
  }
  const encoded: string[] = []
  for (const { target, approvedRoots, recursive, witnessOnly } of entries) {
    const targetPath = posix.resolve(target.linuxPath)
    const distroKey = target.distro.toLowerCase()
    const matchedRoot = approvedRoots
      .map(parsePath)
      .filter((root): root is WslPathInfo => root?.distro.toLowerCase() === distroKey)
      .map((root) => posix.resolve(root.linuxPath))
      .filter((root) => isInside(root, targetPath) && root !== '/')
      .sort((left, right) => right.length - left.length)[0]
    if (!matchedRoot) {
      return null
    }
    const relativeParts = posix.relative(matchedRoot, targetPath).split('/').filter(Boolean)
    if (relativeParts.length === 0) {
      return null
    }
    const rootParts = matchedRoot.split('/').filter(Boolean)
    encoded.push(
      witnessOnly
        ? recursive
          ? 'witness chunk-dir'
          : 'witness file'
        : recursive
          ? 'directory'
          : 'regular file',
      String(rootParts.length),
      ...rootParts,
      String(relativeParts.length),
      ...relativeParts
    )
  }
  return [
    'sh',
    '-c',
    WSL_CONTAINED_DELETE_SCRIPT,
    'orca-wsl-delete',
    ...(entries.length > 1 || entries.some((entry) => entry.witnessOnly) ? ['batch'] : []),
    ...encoded
  ]
}

export function rejectionFromWslDeleteStderr(stderr: string): WslDeleteRejection | null {
  const marker = stderr
    .split(/\r?\n/u)
    .find((line) => line.startsWith(REJECTION_PREFIX))
    ?.slice(REJECTION_PREFIX.length)
  if (!marker) {
    return null
  }
  return marker === 'kind' ? 'unexpected-target-kind' : 'path-outside-known-roots'
}

function isInside(root: string, target: string): boolean {
  const relative = posix.relative(root, target)
  return (
    relative !== '' &&
    relative !== '..' &&
    !relative.startsWith('../') &&
    !posix.isAbsolute(relative)
  )
}
