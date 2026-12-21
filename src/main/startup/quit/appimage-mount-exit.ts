// The FUSE mount must outlive helpers still executing from it, even after a crash.

import { readdirSync, readFileSync, readlinkSync, statSync } from 'node:fs'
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

/** $1 = 100ms ticks to wait, then pid=exe pairs. Never signals; `-ef` ignores a pid that exec'd or was reused. */
export const MOUNT_KEEPALIVE_SCRIPT = `ticks=$1; shift
alive() { for h; do [ /proc/"\${h%%=*}"/exe -ef "\${h#*=}" ] && return 0; done; return 1; }
n=0
while [ $n -lt "$ticks" ] && alive "$@"; do sleep 0.1 || exit; n=$((n+1)); done`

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

function parseSessionId(statContents: string): string | null {
  const closeParen = statContents.lastIndexOf(')')
  if (closeParen === -1) {
    return null
  }
  // Fields after "(comm)": state ppid pgrp session.
  return statContents.slice(closeParen + 2).split(' ')[3] ?? null
}

function readSessionIdSync(pid: number): string | null {
  try {
    return parseSessionId(readFileSync(`/proc/${pid}/stat`, 'utf8'))
  } catch {
    return null
  }
}

async function readSelfSessionId(): Promise<string | null> {
  try {
    return parseSessionId(await readFile('/proc/self/stat', 'utf8'))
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
  let keepaliveFd: number | null = null
  let sessionId: string | null = null
  let fdClosingExec: string | undefined
  let guarded = false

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
    const helpers: string[] = []
    for (const pid of listPidsSync()) {
      const executable = readLinkSync(`/proc/${pid}/exe`)
      if (executable === handlerPath) {
        try {
          // SIGTERM runs handler code that may fault as FUSE unmounts; SIGKILL does not.
          process.kill(pid, 'SIGKILL')
        } catch {
          // The handler may already have exited.
        }
      } else if (
        !guarded &&
        keepaliveFd !== null &&
        sessionId !== null &&
        pid !== process.pid &&
        executable?.startsWith(`${runtimeRoot}/`) &&
        // Detached processes Orca keeps past quit (daemon, provider supervisors) run in their own session.
        readSessionIdSync(pid) === sessionId
      ) {
        helpers.push(`${pid}=${executable}`)
      }
    }
    if (keepaliveFd === null || helpers.length === 0) {
      return
    }
    try {
      // Move the keepalive pipe off stdin before running the loop so nothing can read from it.
      const script = fdClosingExec
        ? `exec 3<&0 </dev/null\n${MOUNT_KEEPALIVE_SCRIPT}`
        : MOUNT_KEEPALIVE_SCRIPT
      const shArgs = [
        '-c',
        script,
        'orca-appimage-mount-keepalive',
        String(HELPER_EXIT_DEADLINE_TICKS),
        ...helpers
      ]
      const watcher = spawnProcess({
        program: fdClosingExec ?? '/bin/sh',
        args: fdClosingExec ? [...FD_CLOSING_EXEC_ARGS, '/bin/sh', ...shArgs] : shArgs,
        cwd: '/',
        // AppRun points PATH and LD_LIBRARY_PATH into the mount this watcher must not depend on.
        env: { PATH: '/usr/bin:/bin' },
        detached: true,
        // Keepalive pipe on fd 0 when wrapped so --exec-without-inherited-fds closes all fds >= 3.
        stdio: fdClosingExec
          ? [keepaliveFd, 'ignore', 'ignore']
          : ['ignore', 'ignore', 'ignore', keepaliveFd]
      })
      watcher.once('error', () => {})
      watcher.unref()
    } catch {
      // Without a watcher the runtime unmounts when main exits, as before.
    }
  }

  process.once('exit', onExit)

  return (async () => {
    ownMount = await isRunningFromOwnMount(runtimeRoot)
    if (!ownMount) {
      process.off('exit', onExit)
      return
    }
    ;[keepaliveFd, sessionId, fdClosingExec] = await Promise.all([
      findKeepaliveFd(identity.appImagePath).catch(() => null),
      readSelfSessionId(),
      resolveLinuxFdClosingExec().catch(() => undefined)
    ])
    if (keepaliveFd !== null && sessionId && fdClosingExec) {
      try {
        const guard = spawnProcess({
          program: fdClosingExec,
          args: ['--hold-appimage-mount', String(process.pid), sessionId, handlerPath],
          cwd: '/',
          env: { PATH: '/usr/bin:/bin' },
          detached: true,
          stdio: [keepaliveFd, 'ignore', 'ignore']
        })
        guarded = true
        const fallback = (): void => {
          guarded = false
        }
        guard.once('error', fallback)
        guard.once('exit', fallback)
        guard.unref()
      } catch {
        // The exit hook still covers clean shutdown.
      }
    }
  })()
}
