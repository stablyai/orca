import { runWslProcess } from '../../wsl/execution/wsl-runner'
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
const LINK_OUTPUT_MAX_BYTES = 256 * 1024 * 1024

// Each path is absolute, so it can't be taken for an option. The "x" keeps newlines at the end of a name.
const ENTER_PARENT = String.raw`
enter() {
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
while [ $# -gt 0 ]; do
  enter "$1" && leads_to "$2" && rm -f -- "$leaf" && [ ! -L "$leaf" ] || bad=1
  shift 2
done
exit $bad`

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

/** One call for all `records`, whose fields go through stdin and never into a command text. */
async function runInDistro(
  script: string,
  records: readonly { hostPath: string; fields?: readonly string[] }[]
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
  const perRecord = first.fields.length
  const result = await runWslProcess({
    distro: first.distro,
    loginPath: 'none',
    script: 'LC_ALL=C; export LC_ALL; exec xargs -0 -n "$1" sh -c "$2" sh',
    // xargs may split a record that does not fit into one run; 255 makes it stop there.
    args: [String(240 * perRecord), `[ $(($# % ${perRecord})) -eq 0 ] || exit 255\n${script}`],
    input: inDistro.map(({ fields }) => fields.map((field) => `${field}\0`).join('')).join(''),
    timeoutMs: LINK_CALL_TIMEOUT_MS,
    maxOutputBytes: LINK_OUTPUT_MAX_BYTES
  })
  if (result.code !== 0 || result.timedOut || result.outputTruncated) {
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

/** Removes only links that still lead to their `target`; throws if one was left. */
export async function removeDistroLinks(links: readonly DistroLinkAt[]): Promise<void> {
  if (links.length > 0) {
    await runInDistro(
      REMOVE_SCRIPT,
      links.map(({ hostPath, link }) => ({ hostPath, fields: [link.target] }))
    )
  }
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
