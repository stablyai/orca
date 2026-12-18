import { readdir, readlink } from 'node:fs/promises'
import { PrioritySemaphore } from '../../shared/concurrency/priority-semaphore'
import { requestSidecarWorker } from '../sidecar-worker/client'
import { MAX_QUEUED_CALLS, runPortScanCommand } from './port-scan-command-client'
import { PORT_SCAN_COMMAND_TIMEOUT_MS } from './port-scan-command-protocol'

const LISTING_RETRY_SCANS = 9
const listings = new PrioritySemaphore(1)
let scansUntilListingRetry = 0

type SocketListing = { holders: { pid: number; inode: number }[]; seen: number }

function isSocketListing(input: unknown, wanted: Set<number>): input is SocketListing {
  return (
    typeof input === 'object' &&
    input !== null &&
    'holders' in input &&
    Array.isArray(input.holders) &&
    'seen' in input &&
    typeof input.seen === 'number' &&
    Number.isSafeInteger(input.seen) &&
    input.seen >= input.holders.length &&
    input.holders.every(
      (row) => Number.isSafeInteger(row?.pid) && row.pid > 0 && wanted.has(row.inode)
    )
  )
}

async function nativeListing(
  wanted: number[],
  inodes: Set<number>
): Promise<SocketListing | undefined> {
  if (process.platform !== 'linux' || wanted.length > 4096 || !wanted.every(Number.isSafeInteger)) {
    return
  }
  return requestSidecarWorker(
    'socket-holders',
    wanted,
    PORT_SCAN_COMMAND_TIMEOUT_MS,
    (value): value is SocketListing => isSocketListing(value, inodes)
  )
}

/** Map listening socket inodes to the pid a full /proc walk keeps: the last holder in /proc's listing order. */
export async function resolveLinuxSocketOwners(
  inodes: Set<number>,
  options: { requireExact?: boolean } = {}
): Promise<Map<number, number>> {
  if (inodes.size === 0) {
    return new Map()
  }
  let pids: string[]
  try {
    pids = (await readdir('/proc')).filter((entry) => /^\d+$/.test(entry))
  } catch {
    return new Map()
  }
  // Kill and allow-list checks read each link exactly; ls prints raw paths, so a crafted name could fake a row.
  if (options.requireExact) {
    return walkProcSocketOwners(pids, inodes)
  }
  // After a failed listing, don't pay for it and the walk on every scan; retry it every 10th scan.
  if (scansUntilListingRetry > 0) {
    scansUntilListingRetry -= 1
    return walkProcSocketOwners(pids, inodes)
  }
  // One serial slot and one deadline cover both the native scan and any worker fallback.
  let parsed: SocketListing | null = null
  if (listings.pendingCount < MAX_QUEUED_CALLS) {
    const release = await listings.acquire(0)
    try {
      const wanted = [...inodes]
      const deadline = performance.now() + PORT_SCAN_COMMAND_TIMEOUT_MS
      parsed =
        (await nativeListing(wanted, inodes)) ??
        parseSocketHolderListing(
          (await runPortScanCommand('/bin/ls', [], undefined, wanted, deadline)).stdout
        )
    } catch {
      // A failed or expired listing leaves the exact walk available.
    } finally {
      release()
    }
  }
  if (!parsed || parsed.seen === 0) {
    scansUntilListingRetry = LISTING_RETRY_SCANS
    return walkProcSocketOwners(pids, inodes)
  }
  return pickLastHolders(parsed.holders, pids, inodes)
}

/** Holder lines and the `seen` total from the worker's listing; null when the total line is missing. */
export function parseSocketHolderListing(output: string): SocketListing | null {
  const holders: { pid: number; inode: number }[] = []
  let seen: number | null = null
  for (const line of output.split('\n')) {
    const holder = /^(\d+) socket:\[(\d+)\]$/.exec(line)
    if (holder) {
      holders.push({ pid: Number(holder[1]), inode: Number(holder[2]) })
      continue
    }
    const total = /^seen (\d+)$/.exec(line)
    if (total) {
      seen = Number(total[1])
    }
  }
  return seen === null ? null : { holders, seen }
}

/** Keep, per inode, the holder a walk in `pidOrder` would visit last; pids missing from it are ones the walk never sees. */
export function pickLastHolders(
  holders: readonly { pid: number; inode: number }[],
  pidOrder: readonly string[],
  inodes: Set<number>
): Map<number, number> {
  const rank = new Map(pidOrder.map((pid, index) => [Number(pid), index]))
  const result = new Map<number, number>()
  for (const { pid, inode } of holders) {
    const index = rank.get(pid)
    const current = result.get(inode)
    if (
      index !== undefined &&
      inodes.has(inode) &&
      (current === undefined || index > (rank.get(current) ?? -1))
    ) {
      result.set(inode, pid)
    }
  }
  return result
}

async function walkProcSocketOwners(
  pids: readonly string[],
  inodes: Set<number>
): Promise<Map<number, number>> {
  const result = new Map<number, number>()
  for (const pidText of pids) {
    let fds: string[]
    try {
      fds = await readdir(`/proc/${pidText}/fd`)
    } catch {
      continue
    }
    const pid = Number.parseInt(pidText, 10)
    for (const fd of fds) {
      let link: string
      try {
        link = await readlink(`/proc/${pidText}/fd/${fd}`)
      } catch {
        continue
      }
      const match = link.match(/^socket:\[(\d+)\]$/)
      if (!match) {
        continue
      }
      const inode = Number.parseInt(match[1], 10)
      if (inodes.has(inode)) {
        result.set(inode, pid)
      }
    }
  }
  return result
}
