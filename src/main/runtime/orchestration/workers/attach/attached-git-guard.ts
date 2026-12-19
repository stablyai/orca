import { access, chmod, constants, mkdir, mkdtemp, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import type { WorkerAttachRole } from '../../../../../shared/orchestration/workers/worker-attach-contract'

// Git runs these with sh on every platform (Git for Windows ships it). A reference transaction
// aborted in "prepared" changes no ref: no commit, reset, checkout of a branch, stash, merge,
// rebase, tag or branch edit; pre-push refuses before anything is sent.
const REFUSE = (what: string) => `#!/bin/sh
echo "Orca: this attached agent may not ${what}; ask the worker it is attached to." >&2
exit 1
`
const HOOKS: Readonly<Record<string, string>> = {
  'reference-transaction': `#!/bin/sh
[ "$1" = "prepared" ] || exit 0
echo "Orca: this attached agent may not change git refs (commit, reset, checkout, stash, merge, push); ask the worker it is attached to." >&2
exit 1
`,
  'pre-commit': REFUSE('commit'),
  'pre-merge-commit': REFUSE('merge'),
  'pre-rebase': REFUSE('rebase'),
  'pre-push': REFUSE('push'),
  'pre-applypatch': REFUSE('apply patches as commits')
}

// Read-only git: these subcommands (and the listed read forms of a few others) run; anything else
// is refused before git starts, so nothing touches the index or the tree. The hooks above still
// hold for a git called by its full path.
const READ_COMMANDS = [
  'status',
  'log',
  'diff',
  'show',
  'blame',
  'annotate',
  'grep',
  'ls-files',
  'ls-tree',
  'ls-remote',
  'rev-parse',
  'rev-list',
  'describe',
  'cat-file',
  'merge-base',
  'shortlog',
  'name-rev',
  'for-each-ref',
  'show-ref',
  'count-objects',
  'check-ignore',
  'check-attr',
  'var',
  'help',
  'version',
  'whatchanged',
  'range-diff',
  'diff-tree',
  'diff-index',
  'diff-files',
  'show-branch',
  'verify-commit',
  'verify-tag'
]

/** realGit: a shell word for the real git (a quoted path, or a variable the caller sets). */
function gitShim(realGit: string): string {
  return `#!/bin/sh
# Orca: read-only git for an attached agent (arch §10). Deny by default: only read commands, and
# only the read forms of a few others, reach git. Config overrides (-c, --config-env) are refused,
# so the hooks Orca set cannot be switched off through this git.
real=${realGit}
no() { echo "Orca: this attached agent may only read git ($1); ask the worker it is attached to." >&2; exit 1; }
sub=""; skip=""; n=0
for a in "$@"; do
  n=$((n + 1))
  if [ -n "$skip" ]; then skip=""; continue; fi
  case "$a" in
    -c|-c*|--config-env|--config-env=*|--exec-path|--exec-path=*) no "config and exec-path overrides are not allowed" ;;
    -C|--git-dir|--work-tree|--namespace) skip=1 ;;
    -*) ;;
    *) sub="$a"; break ;;
  esac
done
rest() { shift "$n"; printf '%s\\n' "$@"; }
args=$(rest "$@")
has() { printf '%s\\n' "$args" | grep -qx -- "$1"; }
first=$(printf '%s\\n' "$args" | head -n 1)
listing() {
  # branch/tag: listing flags only; a name is a pattern only with --list/-l.
  for a in $args; do
    case "$a" in
      -d|-D|-m|-M|-c|-C|-f|-u|-e|-s|-a|-F|--delete|--move|--copy|--force|--set-upstream-to*|--unset-upstream|--track*|--edit-description|--annotate|--sign|--message*|--file*) [ "$sub" = branch ] && [ "$a" = -a ] && continue; no "'git $sub $a' changes refs" ;;
      -*) ;;
      *) has --list || has -l || no "'git $sub $a' creates or changes a ref" ;;
    esac
  done
}
for a in $args; do
  case "$a" in --output|--output=*|-O|-O*|--open-files-in-pager|--open-files-in-pager=*) no "'$a' writes a file or runs a command" ;; esac
done
case "$sub" in
  ""|${READ_COMMANDS.join('|')}) ;;
  branch|tag) listing ;;
  config)
    for a in $args; do
      case "$a" in --unset*|--replace-all|--add|--rename-section|--remove-section|-e|--edit) no "'git config $a' writes config" ;; esac
    done
    has --get || has --get-all || has --get-regexp || has --get-urlmatch || has --list || has -l || no "'git config' sets values" ;;
  stash) case "$first" in list|show) ;; *) no "'git stash \${first:-push}' changes the tree" ;; esac ;;
  worktree) [ "$first" = list ] || no "'git worktree $first' changes worktrees" ;;
  remote) case "$first" in ""|-v|--verbose|show|get-url) ;; *) no "'git remote $first' changes remotes" ;; esac ;;
  reflog) case "$first" in ""|show) ;; *) no "'git reflog $first' changes the reflog" ;; esac ;;
  submodule) case "$first" in ""|status|summary) ;; *) no "'git submodule $first' changes submodules" ;; esac ;;
  *) no "'git $sub' changes the repository or its files" ;;
esac
exec "$real" "$@"
`
}

/** Per-agent directories an attached tester or reviewer writes to instead of shared ones. */
export type AttachedAgentDirs = { root: string; tmp: string; cache: string; out: string }

/** The first executable of that name on this process's PATH, or null. */
async function findOnPath(name: string): Promise<string | null> {
  for (const dir of (process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
    const candidate = join(dir, name)
    const ok = await access(candidate, constants.X_OK).then(
      () => true,
      () => false
    )
    if (ok) {
      return candidate
    }
  }
  return null
}

/**
 * A fresh directory only this user can enter: made by mkdtemp inside a per-user parent (mode 0700,
 * owned by this user, checked), so no other account on the host can plant files the agent runs.
 */
async function privateRoot(): Promise<string> {
  const uid = typeof process.getuid === 'function' ? process.getuid() : null
  const parent = join(tmpdir(), `orca-attached-${uid ?? 'user'}`)
  await mkdir(parent, { recursive: true, mode: 0o700 })
  const info = await stat(parent)
  if (uid !== null && (info.uid !== uid || (info.mode & 0o077) !== 0)) {
    throw new Error(
      `${parent} is not private to this user; refusing to put an agent's git guard there.`
    )
  }
  return mkdtemp(join(parent, 'agent-'))
}

async function writeHooks(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await Promise.all(
    Object.entries(HOOKS).map(async ([name, body]) => {
      const path = join(dir, name)
      await writeFile(path, body, 'utf8')
      await chmod(path, 0o700)
    })
  )
}

/**
 * The launch environment that keeps an attached agent to its role (arch §10): a read-only git shim
 * first on PATH, and Orca's hooks (via GIT_CONFIG core.hooksPath) refusing ref changes and pushes
 * for git run without the shim; GIT_OPTIONAL_LOCKS=0 keeps its reads off the index lock; its temp,
 * cache and output go to its own private directories. A guard against an agent's routine git
 * writes, not a security boundary: an agent that clears its env and runs git by path, or edits
 * files with its shell, is not stopped here; that needs an OS-level sandbox.
 */
export async function attachedLaunchEnv(
  role: WorkerAttachRole
): Promise<{ env: Record<string, string>; dirs: AttachedAgentDirs } | null> {
  if (role === 'peer') {
    return null
  }
  const root = await privateRoot()
  const dirs = {
    root,
    tmp: join(root, 'tmp'),
    cache: join(root, 'cache'),
    out: join(root, 'out')
  }
  const hooks = join(root, 'git-hooks')
  const bin = join(root, 'bin')
  await Promise.all(
    [dirs.tmp, dirs.cache, dirs.out, bin].map((d) => mkdir(d, { recursive: true, mode: 0o700 }))
  )
  await writeHooks(hooks)
  const realGit = await findOnPath('git')
  // Windows shells do not run a sh shim; there the hooks are what holds.
  const shimmed = realGit !== null && process.platform !== 'win32'
  if (shimmed) {
    await writeFile(join(bin, 'git'), gitShim(JSON.stringify(realGit)), 'utf8')
    await chmod(join(bin, 'git'), 0o700)
  }
  return {
    dirs,
    env: {
      GIT_OPTIONAL_LOCKS: '0',
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'core.hooksPath',
      GIT_CONFIG_VALUE_0: hooks,
      TMPDIR: dirs.tmp,
      TMP: dirs.tmp,
      TEMP: dirs.tmp,
      XDG_CACHE_HOME: dirs.cache,
      npm_config_cache: join(dirs.cache, 'npm'),
      ...(shimmed ? { PATH: `${bin}${delimiter}${process.env.PATH ?? ''}` } : {}),
      ORCA_ATTACHED_ROLE: role,
      ORCA_ATTACHED_OUTPUT_DIR: dirs.out
    }
  }
}

/**
 * The same guard for a command job, built by the job's own shell on its host (the coordinator
 * cannot write files there): hooks and the read-only git shim in a temp directory, the env set,
 * the command run, the directory removed, the command's exit status kept.
 */
export function attachedJobCommand(command: string): string {
  const files = [
    ...Object.entries(HOOKS).map(([name, body]) => [`hooks/${name}`, body] as const),
    ['bin/git', gitShim('"$ORCA_REAL_GIT"')] as const
  ]
  const writes = files
    .map(
      ([path, body]) =>
        `cat > "$d/${path}" <<'ORCA_GUARD_EOF'\n${body}ORCA_GUARD_EOF\nchmod 755 "$d/${path}"`
    )
    .join('\n')
  const shown = command.split('\n')[0]
  return [
    `# Orca tester job (read-only git): ${shown}`,
    'd=$(mktemp -d "${TMPDIR:-/tmp}/orca-attached.XXXXXX") || exit 1',
    'mkdir -p "$d/hooks" "$d/bin" "$d/tmp" "$d/cache" "$d/out"',
    writes,
    'ORCA_REAL_GIT=$(command -v git)',
    'export ORCA_REAL_GIT GIT_OPTIONAL_LOCKS=0 GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath',
    'export GIT_CONFIG_VALUE_0="$d/hooks" TMPDIR="$d/tmp" XDG_CACHE_HOME="$d/cache"',
    'export ORCA_ATTACHED_ROLE=tester ORCA_ATTACHED_OUTPUT_DIR="$d/out" PATH="$d/bin:$PATH"',
    `( ${command}\n)`,
    'rc=$?',
    'rm -rf "$d"',
    'exit $rc'
  ].join('\n')
}
