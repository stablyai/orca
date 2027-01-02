/** The new daemon of a takeover as its own process: stops at a named step, then reports how its import ended. */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  configureDetachedRustPtyHost,
  getActiveRustPtyHostClient
} from '../../pty/rust-pty-host/pty-backend'
import { RustPtyHostClient } from '../../pty/rust-pty-host/rust-pty-host-client'
import type { RustPtyHostEndpoint } from '../../pty/rust-pty-host/rust-pty-host-endpoint'
import { createTerminalHostScopeController } from '../process-scopes/terminal-host-scope'
import type { Session } from '../sessions/session'
import { importTerminalHostHandover } from '../terminal-host/terminal-host-handover'

const [stopAt, runtimeDir = '', ownerFilePath = '', bundlePath = '', endpoint = ''] =
  process.argv.slice(2)
const rustHostEndpoint: RustPtyHostEndpoint = JSON.parse(endpoint)
const say = (line: string): boolean => process.stdout.write(`${line}\n`)
const stopHere = async (step: string): Promise<void> => {
  if (stopAt === step) {
    writeFileSync(join(runtimeDir, 'stopped'), '')
    say('stopped')
    await new Promise<void>((resolve) => process.stdin.once('data', () => resolve()))
  }
}

configureDetachedRustPtyHost(
  runtimeDir,
  createTerminalHostScopeController({
    daemonScope: null,
    ownerId: 'successor',
    ownerFilePath,
    setSliceHost: () => {},
    log: () => {},
    readScopeUnit: async () => null
  })
)

let adopted: Session[] = []
const sessions = new Map<string, Session>()
const resumeStream = RustPtyHostClient.prototype.resumeStream
RustPtyHostClient.prototype.resumeStream = async function (this: RustPtyHostClient, timeoutMs) {
  RustPtyHostClient.prototype.resumeStream = resumeStream
  adopted = [...sessions.values()]
  await stopHere('claimed')
  if (stopAt === 'connection-lost') {
    Reflect.get(this, 'stream').closeTransport()
    await stopHere('connection-lost')
  }
  await resumeStream.call(this, timeoutMs)
  await stopHere('resumed')
}

importTerminalHostHandover(
  {
    sessions,
    pendingCreations: new Map(),
    getKilledTombstoneIds: () => [],
    addKilledTombstone: () => {},
    onAdoptedSessionExit: () => {}
  },
  { bundlePath, rustHostEndpoint, expectedBundleDir: runtimeDir }
).then(
  () => say('imported'),
  () => {
    for (const session of adopted) {
      session.write('echo WRONG_DAEMON\r')
    }
    say(`refused, holds host: ${getActiveRustPtyHostClient() !== null}`)
  }
)
