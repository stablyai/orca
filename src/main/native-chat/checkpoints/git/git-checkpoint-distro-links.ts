import { randomUUID } from 'node:crypto'
import { rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { runWslProcess } from '../../../wsl/execution/wsl-runner'
import { distroPathOf } from './git-checkpoint-path-containment'

/** Windows can see that a Linux link is there, but can't read, make or reliably remove it, so the distro does. */
export type DistroLink = {
  target: string
  mtimeMs: number
  ctimeMs: number
  /** Seconds, with as many digits as the distro's `stat` gives. */
  modified: string
}

const LINK_CALL_TIMEOUT_MS = 15_000
const LINK_TIMEOUT_MS = 100
/** The script stops this much earlier by itself, since ending wsl.exe does not end it. */
const STOPS_EARLIER_MS = 5_000
const MAX_LINKS_PER_RUN = 240
// BusyBox `xargs` allows 30 KB for the command, script included.
const MAX_BYTES_PER_RUN = 20_000
const LINK_OUTPUT_MAX_BYTES = 256 * 1024 * 1024

// Each path is absolute, so it can't be taken for an option. The "x" keeps newlines at the end of a name.
const ENTER_PARENT = String.raw`
enter() {
  [ "$(date +%s)" -lt "$deadline" ] || exit 255
  parent=${'$'}{1%/*}; parent=${'$'}{parent:-/}; leaf=./${'$'}{1##*/}
  cd -P -- "$parent" 2>/dev/null && [ "$(pwd -P; echo x)" = "$(printf '%s\nx' "$parent")" ]
}
leads_to() { [ -L "$leaf" ] && [ "$(readlink -n -- "$leaf"; echo x)" = "$(printf '%sx' "$1")" ]; }
bad=0`

// Per run: the count, a line of times for each path, NUL, then a target for each path. One process
// per link would take too long for thousands of them, but BusyBox `readlink` takes one path only.
const READ_SCRIPT = String.raw`
printf '%s\n' $#
only_links=1
for file do [ -L "$file" ] || only_links=0; done
if [ $only_links = 1 ] && readlink -z -- "$1" >/dev/null 2>&1; then
  stat -c '%Y %Z %y|%z' -- "$@" || exit 1
  printf '\0'
  readlink -z -- "$@" || exit 1
  exit 0
fi
for file do
  if [ -L "$file" ]; then stat -c '%Y %Z %y|%z' -- "$file" || exit 1; else echo; fi
done
printf '\0'
for file do
  if [ -L "$file" ]; then readlink -n -- "$file" || exit 1; fi
  printf '\0'
done`

const REMOVE_SCRIPT = String.raw`${ENTER_PARENT}
trap 'exit 255' HUP INT TERM
while [ $# -gt 0 ]; do
  [ -e "$permit" ] || exit 255
  enter "$1" && leads_to "$2" && rm -f -- "$leaf" && [ ! -L "$leaf" ] || bad=1
  shift 2
done
exit $bad`

// Ends every process with the tag in its command line, and succeeds only once none is left. A shell
// that is told to end first waits for its running `rm`.
const END_REMOVAL_SCRIPT = String.raw`
read -r tag && [ -n "$tag" ] && [ -r /proc/self/cmdline ] || exit 1
for round in 1 2 3 4 5 6 7 8 9 10; do
  left=0
  for process in /proc/[0-9]*; do
    case "$( { tr '\0' ' ' <"$process/cmdline"; } 2>/dev/null)" in
      *"$tag"*) left=1; kill "${'$'}{process#/proc/}" 2>/dev/null ;;
    esac
  done
  [ $left = 0 ] && exit 0
  sleep 1
done
exit 1`

/** Failed removals, by the host path of their permit. Ending wsl.exe does not end them in the distro. */
const unendedRemovals = new Map<string, string>()

/** Throws without proof that no failed removal is running, since it would take away links put back by then. */
async function endFailedRemovals(distro: string): Promise<void> {
  for (const [permit, removalDistro] of unendedRemovals) {
    if (removalDistro !== distro) {
      continue
    }
    // First, so that a removal that has not started yet, which the script can't see, removes nothing.
    await rm(permit, { force: true })
    const { code } = await runWslProcess({
      distro,
      loginPath: 'none',
      script: END_REMOVAL_SCRIPT,
      input: `${path.basename(permit)}\n`,
      timeoutMs: LINK_CALL_TIMEOUT_MS
    })
    if (code !== 0) {
      throw new Error('The distro may still be removing Linux links.')
    }
    unendedRemovals.delete(permit)
  }
}

// Without -T, a folder that appears at the path would get the link inside it.
const CREATE_SCRIPT = String.raw`${ENTER_PARENT}
while [ $# -gt 0 ]; do
  if enter "$1" && [ ! -e "$leaf" ] && [ ! -L "$leaf" ] && ln -sT -- "$2" "$leaf" && leads_to "$2"; then
    touch -h -d "@$3" -- "$leaf" 2>/dev/null || touch -h -d "@${'$'}{3%%.*}" -- "$leaf" 2>/dev/null
  else
    bad=1
  fi
  shift 3
done
exit $bad`

export class DistroLinkTimeoutError extends Error {}

/** One call for all `records`, whose fields go through stdin and never into a command text. */
async function runInDistro(
  script: string,
  records: readonly { hostPath: string; fields?: readonly string[] }[],
  permit?: string
): Promise<string> {
  const inDistro = records.map((record) => {
    const file = distroPathOf(record.hostPath)
    if (!file) {
      throw new Error(`No Linux path is known for the link ${record.hostPath}`)
    }
    return { ...file, fields: [file.linuxPath, ...(record.fields ?? [])] }
  })
  const [first] = inDistro
  if (!first || inDistro.some(({ distro }) => distro !== first.distro)) {
    throw new Error('Expected links of one distro.')
  }
  await endFailedRemovals(first.distro)
  const perRecord = first.fields.length
  const stdin = inDistro.map(({ fields }) => fields.map((field) => `${field}\0`).join(''))
  const largest = stdin.reduce((bytes, record) => Math.max(bytes, Buffer.byteLength(record)), 1)
  const perRun = Math.max(1, Math.min(MAX_LINKS_PER_RUN, Math.floor(MAX_BYTES_PER_RUN / largest)))
  const timeoutMs = LINK_CALL_TIMEOUT_MS + LINK_TIMEOUT_MS * records.length
  const result = await runWslProcess({
    distro: first.distro,
    loginPath: 'none',
    script:
      'LC_ALL=C; deadline=$(($(date +%s) + $4)); permit=$5; export LC_ALL deadline permit; exec xargs -0 -n "$1" sh -c "$2" "$3"',
    // xargs may split a record that does not fit into one run; 255 makes it stop there.
    args: [
      String(perRun * perRecord),
      `[ $(($# % ${perRecord})) -eq 0 ] || exit 255\n${script}`,
      permit ? path.basename(permit) : 'sh',
      String(Math.floor((timeoutMs - STOPS_EARLIER_MS) / 1000)),
      (permit && distroPathOf(permit)?.linuxPath) ?? ''
    ],
    input: stdin.join(''),
    timeoutMs,
    maxOutputBytes: LINK_OUTPUT_MAX_BYTES
  })
  if (result.timedOut) {
    throw new DistroLinkTimeoutError('Handling Linux links in the distro took too long.')
  }
  if (result.code !== 0 || result.outputTruncated) {
    throw new Error(`Could not handle Linux links in the distro: ${result.stderr.trim()}`)
  }
  return result.stdout
}

function parseLink(times: string, target: string): DistroLink | null {
  const [, mtime, ctime, mtimeFraction = '', ctimeFraction = ''] =
    /^(\d+) (\d+) [^.|]*(?:\.(\d+))?[^|]*\|[^.]*(?:\.(\d+))?/.exec(times) ?? []
  if (!mtime || !ctime || !target) {
    return null
  }
  const milliseconds = (seconds: string, fraction: string) =>
    Number(seconds) * 1000 + Number(`0.${fraction || '0'}`) * 1000
  return {
    target,
    mtimeMs: milliseconds(mtime, mtimeFraction),
    ctimeMs: milliseconds(ctime, ctimeFraction),
    modified: mtimeFraction ? `${mtime}.${mtimeFraction}` : mtime
  }
}

/** A path without a link, or with one whose target is not valid UTF-8, is null. */
export async function readDistroLinks(
  hostPaths: readonly string[]
): Promise<Map<string, DistroLink | null>> {
  if (hostPaths.length === 0) {
    return new Map()
  }
  const output = await runInDistro(
    READ_SCRIPT,
    hostPaths.map((hostPath) => ({ hostPath }))
  )
  const fields = output.split('\0')
  const links = new Map<string, DistroLink | null>()
  for (let field = 0; field < fields.length - 1;) {
    const [count, ...times] = fields[field++]!.split('\n')
    for (let index = 0; index < Number(count); index++) {
      const target = fields[field++] ?? ''
      const hostPath = hostPaths[links.size]
      if (hostPath === undefined) {
        break
      }
      links.set(hostPath, target.includes('\uFFFD') ? null : parseLink(times[index] ?? '', target))
    }
  }
  if (links.size !== hostPaths.length) {
    throw new Error('Could not read the Linux links in the distro.')
  }
  return links
}

export type DistroLinkAt = { hostPath: string; link: Pick<DistroLink, 'target' | 'modified'> }

/**
 * Removes only links that still lead to their `target`; throws if one was left.
 * It goes on only while its permit, a file in `backupDir`, exists.
 */
export async function removeDistroLinks(
  links: readonly DistroLinkAt[],
  backupDir: string
): Promise<void> {
  const distro = links[0] && distroPathOf(links[0].hostPath)?.distro
  if (!distro) {
    return
  }
  const permit = path.join(backupDir, `orca-rewind-${randomUUID()}`)
  await writeFile(permit, '')
  try {
    const records = links.map(({ hostPath, link }) => ({ hostPath, fields: [link.target] }))
    await runInDistro(REMOVE_SCRIPT, records, permit)
  } catch (error) {
    unendedRemovals.set(permit, distro)
    throw error
  }
  await rm(permit, { force: true }).catch(() => {})
}

/** Creates links where nothing is; throws if one could not be made. */
export async function createDistroLinks(links: readonly DistroLinkAt[]): Promise<void> {
  if (links.length > 0) {
    await runInDistro(
      CREATE_SCRIPT,
      links.map(({ hostPath, link }) => ({ hostPath, fields: [link.target, link.modified] }))
    )
  }
}

/** Windows can't remove a folder that holds Linux links. */
export async function removeDistroFolder(hostPath: string): Promise<void> {
  await runInDistro('rm -rf -- "$1"', [{ hostPath }])
}
