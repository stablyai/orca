import { createHash } from 'node:crypto'
import { decodeWslBase64Payload } from '../codex-accounts/runtime-home/wsl/wsl-codex-auth-batch-reader'
import { readWslDistroRunningState } from '../wsl/discovery/wsl-background-distro-gate'
import { runWslProcess, type WslResult, type WslSpec } from '../wsl/execution/wsl-runner'
import { parseAntigravityNativeCredential } from './native-credential-codec'
import { markPublishedError } from './native-file-credential-stage'
import { antigravityCredentialSlotOf } from './native-credential-slot'
import type { AntigravityCredentialBackend } from './native-account-service'

const CONFLICT =
  'The native Antigravity credential changed during selection; refresh before retrying.'
const CONFLICT_EXIT = 3
const PUBLISHED_CONFLICT_EXIT = 4
const PRE_PUBLISH_EXIT = 5

// agy inside WSL always uses its file store (it detects WSL like isAntigravityFileStorageHost) and
// reads the unified login only while AGY_UNIFIED_LOGIN allows it and its session flag exists.
const ACTIVE = `
cli="$HOME/.gemini/antigravity-cli"
flag="$cli/antigravity-oauth-token-unified-session"
u=\${AGY_UNIFIED_LOGIN:-}
u=\${u#"\${u%%[![:space:]]*}"}
u=\${u%"\${u##*[![:space:]]}"}
case "$u" in ''|1|[Tt][Rr][Uu][Ee]|[Oo][Nn]) unified=1 ;; *) unified=0 ;; esac
if [ "$unified" = 1 ] && [ -e "$flag" ]; then f="$cli/antigravity-oauth-token-unified"; else f="$cli/antigravity-oauth-token"; fi
`

// Why: a guest killed between moving the login aside and linking the new one leaves no live
// login; put the aside copy back first. Stale temp files from killed runs are dropped too.
const HEAL = `
b=\${f##*/}
for hb in antigravity-oauth-token antigravity-oauth-token-unified; do
  hf="\${f%/*}/$hb"
  for d in "\${f%/*}"/."$hb".displaced.*; do
    [ -f "$d" ] && [ ! -L "$d" ] || continue
    if [ ! -e "$hf" ] && [ ! -L "$hf" ] && [ -s "$d" ]; then ln -T -- "$d" "$hf" 2>/dev/null || continue; fi
    rm -f -- "$d"
  done
done
find "\${f%/*}" -maxdepth 1 -type f \\( -name '.antigravity-oauth-token.?*' -o -name '.antigravity-oauth-token-unified.?*' -o -name '.antigravity-oauth-token-unified-session.?*' \\) ! -name '*.displaced.*' -mmin +1 -exec rm -f -- {} + 2>/dev/null || true
`

// Same safety bar as the host file reader: a private regular file no larger than 64 KiB.
const READ_TOKEN = `
if [ -L "$f" ]; then echo unsafe; exit 0; fi
if [ ! -e "$f" ]; then echo missing; exit 0; fi
if [ ! -f "$f" ]; then echo unsafe; exit 0; fi
mode=$(stat -c %a -- "$f") && size=$(stat -c %s -- "$f") || { echo unsafe; exit 0; }
case "$mode" in *00) ;; *) echo unsafe; exit 0 ;; esac
if [ "$size" -gt 65536 ]; then echo unsafe; exit 0; fi
encoded=$(base64 < "$f") || { echo unsafe; exit 0; }
printf 'present:%s\\n' "$encoded" | tr -d '\\n'
`

// Why: agy does not honor locks, so the hash check must cover the live login: within a slot the
// file the publish replaces, across slots the one the flag move retires. $1 is the sha256 of the login
// the switch read (- when none existed); $2 is the new login's; $3 is the slot (legacy or unified).
const WRITE_SCRIPT = `
set -eu
${ACTIVE}
digest() { sha256sum < "$1" | cut -d ' ' -f 1; }
${HEAL}
expected=$1
check_src() {
  slot_exit=\${1:-${CONFLICT_EXIT}}
  if [ "$unified" = 1 ] && [ -e "$flag" ]; then live="$cli/antigravity-oauth-token-unified"; else live="$cli/antigravity-oauth-token"; fi
  [ "$live" = "$f" ] || exit "$slot_exit"
  current=-
  if [ -e "$f" ] || [ -L "$f" ]; then
    if [ -L "$f" ] || [ ! -f "$f" ]; then exit ${CONFLICT_EXIT}; fi
    current=$(digest "$f")
  fi
  [ "$current" = "$expected" ] || exit ${CONFLICT_EXIT}
}
if [ "$3" = unified ]; then [ "$unified" = 1 ] || exit ${PRE_PUBLISH_EXIT}; dst="$cli/antigravity-oauth-token-unified"; else dst="$cli/antigravity-oauth-token"; fi
dst_before=-
if [ "$dst" != "$f" ]; then
  if [ -L "$dst" ] || { [ -e "$dst" ] && [ ! -f "$dst" ]; }; then
    exit ${PRE_PUBLISH_EXIT}
  elif [ -f "$dst" ]; then
    dst_before=$(digest "$dst")
    [ -n "$dst_before" ] || exit ${PRE_PUBLISH_EXIT}
  fi
fi
check_src
umask 077
dir=$(dirname -- "$f")
mkdir -p -- "$dir"
if [ "$dst" != "$f" ]; then
  # Why: capture destination baseline before validating source, publish without overwriting a
  # destination created/updated during staging, then publish via the session flag.
  tmp=$(mktemp "$dir/.\${dst##*/}.XXXXXX")
  tmpflag=
  displaced=
  moved=
  published=
  trap 'rm -f -- "$tmp" "$tmp.link" "$tmpflag"; if [ -n "$displaced" ]; then if [ -n "$published" ] || { [ -z "$moved" ] && [ ! -s "$displaced" ]; } || ln -T -- "$displaced" "$dst" 2>/dev/null || [ -e "$dst" ] || [ -L "$dst" ]; then rm -f -- "$displaced"; fi; fi' EXIT
  trap 'exit 130' HUP INT TERM
  cat > "$tmp"
  [ "$(digest "$tmp")" = "$2" ] || exit ${PRE_PUBLISH_EXIT}
  chmod 600 "$tmp"
  if [ "$dst_before" = - ]; then
    ln -T -- "$tmp" "$dst" 2>/dev/null || exit ${CONFLICT_EXIT}
  else
    # Why: probe hard-link support before moving the existing destination aside so unsupported filesystems fail safely.
    ln -T -- "$tmp" "$tmp.link"
    rm -f -- "$tmp.link"
    displaced=$(mktemp "$dir/.\${dst##*/}.displaced.XXXXXX")
    mv -f -- "$dst" "$displaced" || exit ${CONFLICT_EXIT}
    moved=1
    [ "$(digest "$displaced")" = "$dst_before" ] || exit ${CONFLICT_EXIT}
    ln -T -- "$tmp" "$dst" 2>/dev/null || exit ${CONFLICT_EXIT}
    published=1
  fi
  check_src ${PUBLISHED_CONFLICT_EXIT}
  if [ "$3" = unified ]; then
    tmpflag=$(mktemp "$dir/.antigravity-oauth-token-unified-session.XXXXXX")
    chmod 600 "$tmpflag"
    mv -fT -- "$tmpflag" "$flag"
  else
    rm -f -- "$flag"
  fi
  post_src=-
  if [ -e "$f" ] || [ -L "$f" ]; then
    if [ -L "$f" ] || [ ! -f "$f" ]; then exit ${PUBLISHED_CONFLICT_EXIT}; fi
    post_src=$(digest "$f")
  fi
  [ "$post_src" = "$expected" ] || exit ${PUBLISHED_CONFLICT_EXIT}
  exit 0
fi
tmp=$(mktemp "$dir/.$b.XXXXXX")
displaced=
moved=
published=
# Why: restore a login moved aside unless one is live again or ours was published; any live login is newer.
trap 'rm -f -- "$tmp" "$tmp.link"; if [ -n "$displaced" ]; then if [ -n "$published" ] || { [ -z "$moved" ] && [ ! -s "$displaced" ]; } || ln -T -- "$displaced" "$f" 2>/dev/null || [ -e "$f" ] || [ -L "$f" ]; then rm -f -- "$displaced"; fi; fi' EXIT
trap 'exit 130' HUP INT TERM
cat > "$tmp"
# Why: a cut-off stdin must never replace a login with a partial or empty file.
[ "$(digest "$tmp")" = "$2" ] || exit ${PRE_PUBLISH_EXIT}
chmod 600 "$tmp"
if [ "$current" = - ]; then
  ln -T -- "$tmp" "$f" 2>/dev/null || exit ${CONFLICT_EXIT}
  exit 0
fi
# Why: probes hard-link support, so a filesystem without it fails before the live file moves.
ln -T -- "$tmp" "$tmp.link"
rm -f -- "$tmp.link"
displaced=$(mktemp "$dir/.$b.displaced.XXXXXX")
mv -f -- "$f" "$displaced" || exit ${CONFLICT_EXIT}
moved=1
# Why: hash the file actually moved aside, and link so a login agy wrote meanwhile is never overwritten.
[ "$(digest "$displaced")" = "$1" ] || exit ${CONFLICT_EXIT}
ln -T -- "$tmp" "$f" 2>/dev/null || exit ${CONFLICT_EXIT}
published=1
`

type WslCredentialDeps = {
  runningState: (distro: string) => Promise<'running' | 'stopped' | 'unverifiable'>
  run: (
    spec: WslSpec
  ) => Promise<
    Pick<WslResult, 'code' | 'stdout' | 'timedOut'> &
      Partial<Pick<WslResult, 'environmentResolved'>>
  >
}

const defaultDeps: WslCredentialDeps = {
  runningState: (distro) => readWslDistroRunningState(distro),
  run: runWslProcess
}

const READ_ONLY_WSL_WRITE_ERROR =
  'Antigravity account switching in WSL is unavailable with isolated Antigravity profiles.'

function createWslGuestReader(distro: string, deps: WslCredentialDeps) {
  const label = `WSL (${distro})`
  async function guest(
    spec: Pick<WslSpec, 'args' | 'input' | 'maxOutputBytes' | 'signal'> & { script: string },
    loginPath: 'none' | 'preferred' = 'none'
  ) {
    if (spec.signal?.aborted) {
      throw spec.signal.reason ?? new Error('Aborted')
    }
    const state = await deps.runningState(distro)
    if (spec.signal?.aborted) {
      throw spec.signal.reason ?? new Error('Aborted')
    }
    if (state !== 'running') {
      throw new Error(
        state === 'stopped'
          ? `${label} is not running. Start it, then refresh Antigravity accounts.`
          : `Orca could not confirm that ${label} is running. Refresh Antigravity accounts to try again.`
      )
    }
    return deps.run({ ...spec, distro, loginPath, timeoutMs: 10_000 })
  }

  async function readCredential(loginPath: 'none' | 'preferred', signal?: AbortSignal) {
    const result = await guest(
      {
        script: ACTIVE + (loginPath === 'none' ? HEAL : '') + READ_TOKEN,
        maxOutputBytes: 128 * 1024,
        signal
      },
      loginPath
    )
    if (loginPath === 'preferred' && !result.environmentResolved) {
      return null
    }
    const row = result.stdout.trim()
    if (result.code === 0 && !result.timedOut && row === 'missing') {
      return null
    }
    const contents =
      result.code === 0 && !result.timedOut && row.startsWith('present:')
        ? decodeWslBase64Payload(row.slice('present:'.length))
        : null
    if (contents === null) {
      throw new Error(`The Antigravity credential file in ${label} could not be read safely.`)
    }
    return parseAntigravityNativeCredential(contents)
  }

  return { label, guest, readCredential }
}

/** Read-only WSL guest credential observer: samples the CLI login without healing or writing. */
export function createReadOnlyAntigravityWslCredentialBackend(
  distro: string,
  deps: WslCredentialDeps = defaultDeps
): AntigravityCredentialBackend {
  const { readCredential } = createWslGuestReader(distro, deps)
  return {
    read: (signal) => readCredential('preferred', signal),
    readForUsage: (signal) => readCredential('preferred', signal),
    write: async () => {
      throw new Error(READ_ONLY_WSL_WRITE_ERROR)
    }
  }
}

/** agy's credential file inside one WSL distro; never starts the distro to read or write it. */
export function createAntigravityWslCredentialBackend(
  distro: string,
  deps: WslCredentialDeps = defaultDeps
): AntigravityCredentialBackend {
  const { label, guest, readCredential } = createWslGuestReader(distro, deps)

  return {
    read: (signal) => readCredential('none', signal),
    // Usage must sample the CLI's login HOME without repairing any guest files.
    readForUsage: (signal) => readCredential('preferred', signal),
    async write(contents, expected) {
      const slot = antigravityCredentialSlotOf(parseAntigravityNativeCredential(contents))
      const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex')
      const result = await guest({
        script: WRITE_SCRIPT,
        args: [expected === null ? '-' : sha256(expected), sha256(contents), slot],
        input: contents
      })
      if (result.code === CONFLICT_EXIT && !result.timedOut) {
        throw new Error(CONFLICT)
      }
      if (result.code === PUBLISHED_CONFLICT_EXIT && !result.timedOut) {
        throw markPublishedError(new Error(CONFLICT))
      }
      if (result.code === PRE_PUBLISH_EXIT && !result.timedOut) {
        throw new Error(`Antigravity could not update its credential file in ${label}.`)
      }
      if (result.code !== 0 || result.timedOut) {
        // Why: any failure but the pre-publish conflict may follow the link, so refresh anyway.
        throw markPublishedError(
          new Error(`Antigravity could not update its credential file in ${label}.`)
        )
      }
      try {
        if ((await readCredential('none'))?.contents !== contents) {
          throw new Error(CONFLICT)
        }
      } catch (error) {
        throw markPublishedError(error)
      }
    }
  }
}
