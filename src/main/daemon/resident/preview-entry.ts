import { realpathSync } from 'node:fs'
import { writeFile, rename } from 'node:fs/promises'
import { dirname, basename, join } from 'node:path'
import { resolveDaemonUnixSocketPath } from '../endpoint/publication/daemon-socket-endpoint-path'
import { parseArgs } from '../launch/daemon-command-arguments'
import { configure, counters, group } from './resident'
import { Model } from './bridge'

export function probeTerminalPreview(): void {
  const model = new Model(8, 3, 8)
  try {
    const output = new Uint32Array(51)
    if (
      model.feed(new TextEncoder().encode('VT'), 2) !== 2 ||
      model.stats()[0] !== 2 ||
      model.grid(output) !== output.length ||
      output[4] !== 86 ||
      output[6] !== 84
    ) {
      throw new Error('Unexpected terminal grid or cursor')
    }
  } finally {
    model.close()
  }
}

export function enableTerminalPreview(args: string[]): void {
  const { socketPath: socket, tokenPath: token, pidPath, appVersion } = parseArgs(args)
  const home = process.env.HOME
  const base = home && dirname(home)
  if (!home || !base || basename(base) !== '.orca-vt-preview-1' || home !== join(base, 'home')) {
    throw new Error('Use the Orca Terminal Preview launcher')
  }
  const data = join(base, 'data')
  const runtime = join(data, 'daemon')
  if (
    process.env.ORCA_USER_DATA_PATH !== data ||
    realpathSync(runtime) !== runtime ||
    !pidPath ||
    socket !== resolveDaemonUnixSocketPath(runtime, basename(socket)) ||
    dirname(token) !== runtime ||
    dirname(pidPath) !== runtime
  ) {
    throw new Error('Orca Terminal Preview requires a private terminal profile')
  }
  probeTerminalPreview()
  process.env.ORCA_DISABLE_MACOS_LOGIN_SHELL = '1'
  configure('trial')
  const status = join(runtime, 'terminal-preview.json')
  const tmp = `${status}.${process.pid}`
  let previous = ''
  let busy = false
  async function publish() {
    if (busy) {
      return
    }
    const next = `${JSON.stringify(
      {
        build: appVersion,
        arch: process.arch,
        daemonPid: process.pid,
        nativeActive: group.size,
        startedStock: counters.startedStock,
        promptFits: counters.firstFits,
        nativeOpened: counters.opened,
        nativeWrites: counters.writes,
        nativeCharacters: counters.input,
        nativeRestored: counters.restore,
        xtermHandoffs: counters.journal.flipped,
        reasons: counters.journal.reasons,
        nativeUnavailable: counters.bypassed,
        nativeAborted: counters.aborted
      },
      null,
      2
    )}\n`
    if (previous === next) {
      return
    }
    busy = true
    try {
      await writeFile(tmp, next, { mode: 0o600 })
      await rename(tmp, status)
      previous = next
    } catch {
      // Status reporting is optional and must never delay a terminal.
    } finally {
      busy = false
    }
  }
  void publish()
  setInterval(publish, 1500).unref()
}
