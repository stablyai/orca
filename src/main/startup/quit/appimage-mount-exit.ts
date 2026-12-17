// The AppImage runtime unmounts once every holder of its keepalive pipe exits, so on-mount helpers
// still exiting after main SIGBUS. Kill Crashpad on exit; lend the pipe at startup to an off-mount
// watcher that wakes when main dies by any means (crash and SIGKILL skip exit hooks) and then waits.

import { readdirSync, readlinkSync, statSync } from 'node:fs'
import { readdir, readFile, readlink, realpath, stat } from 'node:fs/promises'
// posix: /proc paths are Linux-only, and tests run this matcher on every host.
import { posix } from 'node:path'
import { spawnProcess } from '@orca/process-host'
import {
  FD_CLOSING_EXEC_ARGS,
  resolveLinuxFdClosingExec
} from '../../daemon/launch/daemon-fd-closing-exec'
import { resolveAppImageRuntimeIdentity } from '../../updater/linux-package/appimage-runtime-identity'

// Chromium children and Node helpers exit within ms of main; 10s bounds a wedged one's mount hold.
const HELPER_EXIT_DEADLINE_TICKS = 100
const O_ACCMODE = 0o3
const O_RDONLY = 0o0
const O_WRONLY = 0o1

/**
 * $1 = 100ms ticks, $2 = main's session, $3 = main's exe, $4 = Crashpad handler. Blocks until stdin
 * EOFs (main died), then waits on main's exe in its session and the handler. Never signals; a zombie
 * or reused pid fails `-ef`.
 */
export const MOUNT_KEEPALIVE_SCRIPT = `ticks=$1 session=$2 main=$3 handler=$4
read -r _
in_session() { read -r st < "$1/stat" || return 1; st=\${st##*) }; set -- $st; [ "$4" = "$session" ]; }
helpers=
for p in /proc/[0-9]*; do
  if { [ "$p/exe" -ef "$main" ] && in_session "$p"; } 2>/dev/null || [ "$p/exe" -ef "$handler" ]; then helpers="$helpers $p"; fi
done
alive() { for p in $helpers; do [ "$p/exe" -ef "$main" ] || [ "$p/exe" -ef "$handler" ] && return 0; done; return 1; }
n=0
while [ $n -lt "$ticks" ] && alive; do sleep 0.1 || exit; n=$((n+1)); done`

function listPidsSync(): number[] {
  try {
    return readdirSync('/proc')
      .filter((entry) => /^\d+$/.test(entry))
      .map(Number)
  } catch {
    return []
  }
}

function readLinkSync(path: string): string | null {
  try {
    return readlinkSync(path)
  } catch {
    return null
  }
}

async function readSelfSessionId(): Promise<string | null> {
  try {
    const statContents = await readFile('/proc/self/stat', 'utf8')
    const closeParen = statContents.lastIndexOf(')')
    // Fields after "(comm)": state ppid pgrp session.
    return closeParen === -1 ? null : (statContents.slice(closeParen + 2).split(' ')[3] ?? null)
  } catch {
    return null
  }
}

async function listPids(): Promise<number[]> {
  try {
    return (await readdir('/proc')).filter((entry) => /^\d+$/.test(entry)).map(Number)
  } catch {
    return []
  }
}

async function readLink(path: string): Promise<string | null> {
  try {
    return await readlink(path)
  } catch {
    return null
  }
}

type PipeFdScan = {
  /** Pipe links where this process holds only the requested access mode (not both ends). */
  exclusivePipes: Map<string, number>
  hasFuseFd: boolean
}

async function scanProcessFds(pid: number | 'self', accessMode: number): Promise<PipeFdScan> {
  const exclusivePipes = new Map<string, number>()
  const otherModePipes = new Set<string>()
  let hasFuseFd = false
  let fds: string[]
  try {
    fds = await readdir(`/proc/${pid}/fd`)
  } catch {
    return { exclusivePipes, hasFuseFd }
  }
  for (const fd of fds) {
    try {
      const link = await readlink(`/proc/${pid}/fd/${fd}`)
      if (link === '/dev/fuse') {
        hasFuseFd = true
        continue
      }
      if (!link.startsWith('pipe:')) {
        continue
      }
      const fdinfo = await readFile(`/proc/${pid}/fdinfo/${fd}`, 'utf8')
      const flags = /^flags:\s+([0-7]+)$/m.exec(fdinfo)?.[1]
      if (flags === undefined) {
        continue
      }
      if ((Number.parseInt(flags, 8) & O_ACCMODE) === accessMode) {
        exclusivePipes.set(link, Number(fd))
      } else {
        otherModePipes.add(link)
      }
    } catch {
      // A vanished or unreadable fd must not abort scanning the remaining fds.
    }
  }
  for (const link of otherModePipes) {
    exclusivePipes.delete(link)
  }
  return { exclusivePipes, hasFuseFd }
}

// type2-runtime: the FUSE server writes to a pipe whose read end it hands to the launched app.
async function findKeepaliveFd(appImagePath: string): Promise<number | null> {
  const { exclusivePipes: readEnds } = await scanProcessFds('self', O_RDONLY)
  if (readEnds.size === 0) {
    return null
  }
  let realAppImagePath: string
  try {
    realAppImagePath = await realpath(appImagePath)
  } catch {
    return null
  }
  for (const pid of await listPids()) {
    if (pid === process.pid || (await readLink(`/proc/${pid}/exe`)) !== realAppImagePath) {
      continue
    }
    const { exclusivePipes: writeEnds, hasFuseFd } = await scanProcessFds(pid, O_WRONLY)
    if (!hasFuseFd) {
      continue
    }
    for (const link of writeEnds.keys()) {
      const fd = readEnds.get(link)
      if (fd !== undefined) {
        return fd
      }
    }
  }
  return null
}

// Extract-and-run reuses one digest-named dir across concurrent launches and has no FUSE mount to lose.
async function isRunningFromOwnMount(runtimeRoot: string): Promise<boolean> {
  try {
    const [rootStat, parentStat] = await Promise.all([
      stat(runtimeRoot),
      stat(posix.dirname(runtimeRoot))
    ])
    return rootStat.dev !== parentStat.dev
  } catch {
    return false
  }
}

function armMountKeepalive(
  keepaliveFd: number,
  sessionId: string,
  handlerPath: string,
  fdClosingExec: string | undefined
): void {
  const shArgs = [
    '-c',
    MOUNT_KEEPALIVE_SCRIPT,
    'orca-appimage-mount-keepalive',
    String(HELPER_EXIT_DEADLINE_TICKS),
    sessionId,
    process.execPath,
    handlerPath
  ]
  try {
    const watcher = spawnProcess({
      program: fdClosingExec ?? '/bin/sh',
      args: fdClosingExec ? [...FD_CLOSING_EXEC_ARGS, '/bin/sh', ...shArgs] : shArgs,
      cwd: '/',
      // AppRun points PATH and LD_LIBRARY_PATH into the mount this watcher must not depend on.
      env: { PATH: '/usr/bin:/bin' },
      detached: true,
      // Only main holds the stdin pipe's other end. Keepalive on stdout survives --exec-without-inherited-fds.
      stdio: ['pipe', keepaliveFd, 'ignore']
    })
    watcher.once('error', () => {})
    watcher.unref()
  } catch {
    // Without a watcher the runtime unmounts when main exits, as before.
  }
}

/** Register Node's exit hook synchronously (before preflight can exit) while discovering /proc state async. */
export function installAppImageMountExit(): Promise<void> {
  const runtimeRoot = posix.dirname(process.execPath)
  // Validate now because the AppImage may be moved, replaced or deleted before exit.
  const identity = resolveAppImageRuntimeIdentity()
  if (!identity) {
    return Promise.resolve()
  }
  const handlerPath = posix.join(runtimeRoot, 'chrome_crashpad_handler')
  let ownMount: boolean | null = null

  const onExit = (): void => {
    if (ownMount === false) {
      return
    }
    if (ownMount === null) {
      try {
        const [rootDev, parentDev] = [runtimeRoot, posix.dirname(runtimeRoot)].map(
          (dir) => statSync(dir).dev
        )
        if (rootDev === parentDev) {
          return
        }
      } catch {
        return
      }
    }
    for (const pid of listPidsSync()) {
      if (readLinkSync(`/proc/${pid}/exe`) !== handlerPath) {
        continue
      }
      try {
        // SIGTERM runs handler code that may fault as FUSE unmounts; SIGKILL does not.
        process.kill(pid, 'SIGKILL')
      } catch {
        // The handler may already have exited.
      }
    }
  }

  process.once('exit', onExit)

  return (async () => {
    ownMount = await isRunningFromOwnMount(runtimeRoot)
    if (!ownMount) {
      process.off('exit', onExit)
      return
    }
    const [keepaliveFd, sessionId, fdClosingExec] = await Promise.all([
      findKeepaliveFd(identity.appImagePath).catch(() => null),
      readSelfSessionId(),
      resolveLinuxFdClosingExec().catch(() => undefined)
    ])
    if (keepaliveFd !== null && sessionId !== null) {
      armMountKeepalive(keepaliveFd, sessionId, handlerPath, fdClosingExec)
    }
  })()
}
