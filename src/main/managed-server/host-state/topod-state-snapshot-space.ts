// Prune unreferenced captures and check disk space before stopping the incumbent, preserving service when no snapshot fits (#30491).
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import {
  isWindowsRemoteHost,
  type RemoteHostPlatform
} from '../../ssh/remote-host/ssh-remote-platform'
import { TOPOD_SNAPSHOT_FAILURE, TOPOD_SNAPSHOT_MEMBERS } from './topod-state-snapshot-members'
import { dfAvailableKb, formatKb } from './remote-filesystem-space'

const SPACE_MARKER = 'SNAPSHOT_SPACE'
const CAPTURE_PREFIX = 'pre-'
// Allow tar overhead and state growth between measurement and server stop.
const SPACE_FACTOR = 1.05
const SPACE_SLACK_KB = 1024
const SPACE_SCAN_DEADLINE_SECONDS = 12

/** Prune unreferenced pre-* captures; rollback rescues uniquely preserve the newer build's state. */
export function pruneTopodSnapshotsScript(snapshotsRoot: string, keep: readonly string[]): string {
  return [
    `for old in ${quotePosixShell(snapshotsRoot)}/${CAPTURE_PREFIX}*; do [ -d "$old" ] || continue;`,
    `case "\${old##*/}" in (${prunePatterns(keep)}) ;; (*) rm -rf "$old";; esac; done;`
  ].join(' ')
}

function prunePatterns(keep: readonly string[]): string {
  // Quote literal version names; parenthesized case patterns avoid bash 3.2 misparsing inside command substitution.
  return keep.length > 0 ? keep.map(quotePosixShell).join('|') : "''"
}

/** Read-only KB measurement before shutdown; UNMEASURED on timeout, null command on Windows. */
export function topodSnapshotSpaceCommand(
  host: RemoteHostPlatform,
  userDataDir: string,
  snapshotsRoot: string,
  baseDir: string,
  keep: readonly string[]
): string | null {
  if (isWindowsRemoteHost(host)) {
    return null
  }
  const root = quotePosixShell(userDataDir)
<<<<<<< HEAD:src/main/managed-server/host-state/topod-state-snapshot-space.ts
  const members = TOPOD_SNAPSHOT_MEMBERS.map((member) => `${root}/${quotePosixShell(member)}`)
  const sum = `awk '{ total += $1 } END { print total + 0 }'`
=======
  const members = ORCAD_SNAPSHOT_MEMBERS.map((member) => `${root}/${quotePosixShell(member)}`)
  // Shell arithmetic, not awk: minimal distros ship none (#65477). du -sk prints whole KiB.
  const sum =
    'total=0; while read -r kb rest; do case "$kb" in ("" | *[!0-9]*) ;; (*) total=$((total + kb));; esac; done; echo "$total"'
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32:src/main/managed-server/host-state/orcad-state-snapshot-space.ts
  return [
    // Bound both scans within the exec timeout; older BusyBox requires timeout -t SECS.
    `deadline=; if timeout 1 true 2>/dev/null; then deadline="timeout ${SPACE_SCAN_DEADLINE_SECONDS}";`,
    `elif timeout -t 1 true 2>/dev/null; then deadline="timeout -t ${SPACE_SCAN_DEADLINE_SECONDS}"; fi;`,
    `set --; for old in ${quotePosixShell(snapshotsRoot)}/${CAPTURE_PREFIX}*; do [ -d "$old" ] || continue;`,
    `case "\${old##*/}" in (${prunePatterns(keep)}) ;; (*) set -- "$@" "$old";; esac; done;`,
    `need=$($deadline du -sk ${members.join(' ')} 2>/dev/null); need_status=$?;`,
    'reclaim=; reclaim_status=0; if [ $# -gt 0 ]; then reclaim=$($deadline du -sk "$@" 2>/dev/null); reclaim_status=$?; fi;',
    `if [ "$need_status" -ge 124 ] || [ "$reclaim_status" -ge 124 ]; then echo "${SPACE_MARKER} UNMEASURED"; else`,
    `echo "${SPACE_MARKER} $(printf '%s\\n' "$need" | { ${sum}; }) $(printf '%s\\n' "$reclaim" | { ${sum}; })`,
    `$(df -Pk ${quotePosixShell(baseDir)} 2>/dev/null | tail -n 1)"; fi`
  ].join(' ')
}

/** availableKb includes space the capture's prune can reclaim. */
type TopodSnapshotSpace = { neededKb: number; availableKb: number; reclaimKb: number }

/** Missing/unreadable measurements defer the decision to capture itself. */
export function parseTopodSnapshotSpace(output: string): TopodSnapshotSpace | null {
  const line = output
    .split('\n')
    .toReversed()
    .find((candidate) => candidate.startsWith(`${SPACE_MARKER} `))
  const [, need, reclaim, ...df] = (line ?? '').trim().split(/\s+/u)
  const available = dfAvailableKb(df.join(' '))
  if (!need || !reclaim || !/^\d+$/u.test(need) || !/^\d+$/u.test(reclaim) || available === null) {
    return null
  }
  return {
    neededKb: Number(need),
    availableKb: available + Number(reclaim),
    reclaimKb: Number(reclaim)
  }
}

export function topodSnapshotShortfallKb(space: TopodSnapshotSpace | null): number | null {
  if (!space || space.neededKb === 0) {
    return null
  }
  const required = Math.ceil(space.neededKb * SPACE_FACTOR) + SPACE_SLACK_KB
  return space.availableKb >= required ? null : required - space.availableKb
}

export function topodSnapshotShortfallMessage(
  space: TopodSnapshotSpace,
  shortfallKb: number,
  where: { userDataDir: string; baseDir: string; fullVersion: string; active: string | null }
): string {
  // A recorded active version does not prove the server is running.
  const keeps = where.active
    ? `The update left the current server (${where.active}) in place.`
    : 'Topo cannot start its server on this host until then.'
  const free = formatKb(space.availableKb - space.reclaimKb)
  const reclaim =
    space.reclaimKb > 0
      ? ` (plus ${formatKb(space.reclaimKb)} Topo would reclaim from earlier snapshots)`
      : ''
  return (
    `Not enough disk space to snapshot ${where.userDataDir} before activating ` +
    `${where.fullVersion}: the filesystem holding ${where.baseDir} has ` +
    `${free} free${reclaim}, and the snapshot needs about ` +
    `${formatKb(space.neededKb)}. Free at least ${formatKb(shortfallKb)} there (or raise the ` +
    `quota), then reconnect. ${keeps} Nothing was stopped.`
  )
}

export function topodSnapshotFailureReason(output: string): string | null {
  const line = output
    .split('\n')
    .toReversed()
    .find((candidate) => candidate.startsWith(`${TOPOD_SNAPSHOT_FAILURE} `))
  const reason = line?.slice(TOPOD_SNAPSHOT_FAILURE.length).trim()
  return reason ? reason : null
}
