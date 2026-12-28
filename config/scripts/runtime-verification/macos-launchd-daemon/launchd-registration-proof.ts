// Which copy of the helper macOS keeps registered, when that happens, and whether a crash on Node does the same.
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import {
  getMacDaemonBundleRoot,
  releaseMacDaemonCopy
} from '../../../../src/main/daemon/executable-host/macos/macos-daemon-bundle'
import { retireUnusedMacDaemonCopy } from '../../../../src/main/daemon/executable-host/macos/macos-daemon-bundle-retirement'
import {
  freshProfile,
  JIT_VERSION,
  launch,
  prepareCopy,
  profile,
  quitApp,
  selectRuntime,
  stop
} from './launchd-proof-app'
import { check, isAlive, run, runtimeOf } from './macos-process-inspection'

const registered = (): string[] =>
  run('/bin/sh', [
    '-c',
    `/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -dump Bundle | awk '/^path:/{p=$0} /^reg date:/{if (p ~ /Orca/) print p " | " $0}' | sed 's/  */ /g'`
  ])
    .split('\n')
    .filter(Boolean)

const resolves = (): string =>
  run('/usr/bin/osascript', [
    '-l',
    'JavaScript',
    '-e',
    `ObjC.import('AppKit'); const w = $.NSWorkspace.sharedWorkspace; const u = w.URLForApplicationWithBundleIdentifier('com.stablyai.orca'); const a = w.URLsForApplicationsWithBundleIdentifier('com.stablyai.orca'); JSON.stringify({ opens: u.js ? u.path.js : null, all: a.js.map((x) => x.path.js) })`
  ])

export async function watchRegistrations(): Promise<void> {
  const say = (when: string): void => {
    const list = registered()
    console.log(`[registered] ${when}: ${list.length}\n${list.map((l) => `    ${l}`).join('\n')}`)
  }
  say('before any launch')
  console.log(`[registered] macOS opens ${resolves()}`)
  for (const runtime of ['node', 'bun-jit'] as const) {
    for (const signal of ['SIGTERM', 'SIGKILL', 'SIGSEGV'] as const) {
      // A crash report could open a window on a Mac in use.
      if (signal === 'SIGSEGV' && process.env.ORCA_PROOF_NO_SUDO) {
        continue
      }
      const tag = `${runtime} ${signal}`
      freshProfile(`registered-${runtime}-${signal.toLowerCase()}`)
      profile.version = JIT_VERSION
      const before = new Set(registered())
      const mine = (): string[] => registered().filter((l) => !before.has(l))
      selectRuntime(runtime)
      const preparing = performance.now()
      await prepareCopy(runtime)
      console.log(
        `[registered] ${tag}: copy made in ${Math.round(performance.now() - preparing)} ms, new ${JSON.stringify(mine())}`
      )
      const { session } = await launch()
      const { pid } = session
      check(runtimeOf(pid) === runtime, `${tag}: runs on ${runtime}`)
      await session.openShell('kept')
      await delay(2_000)
      console.log(`[registered] ${tag}: running, new ${JSON.stringify(mine())}`)
      process.kill(pid, signal)
      const at = performance.now()
      session.release()
      while (isAlive(pid) && performance.now() - at < 10_000) {
        await delay(50)
      }
      for (const ms of [500, 3_000, 10_000]) {
        await delay(Math.max(0, ms - (performance.now() - at)))
        console.log(`[registered] ${tag}: ${ms} ms after, new ${JSON.stringify(mine())}`)
      }
      console.log(`[registered] ${tag}: with it, macOS opens ${resolves()}`)
      // The next start on Node, as after a real crash.
      selectRuntime('node')
      const next = await launch()
      await delay(1_000)
      await stop(next.session)
      quitApp()
      const root = getMacDaemonBundleRoot(profile.userData)
      const copies = (): string[] =>
        readdirSync(root).filter((name) => name.startsWith('terminal-host-'))
      for (const name of copies()) {
        releaseMacDaemonCopy(join(root, name))
        await retireUnusedMacDaemonCopy(join(root, name))
      }
      const left = mine()
      console.log(
        `[registered] ${left.length ? 'LEFT' : 'NONE LEFT'} ${tag}: copies on disk ${copies().length}, ${JSON.stringify(left)}`
      )
    }
  }
  say('at the end')
}
