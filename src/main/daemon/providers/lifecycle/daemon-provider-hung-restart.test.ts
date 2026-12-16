import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { getLocalPtyProvider, setLocalPtyProvider } from '../../../ipc/pty/provider/registry'
import { inspectProcessLiveness } from '../../endpoint/identity/daemon-process-inspection'
import { getProcessStartedAtMs } from '../../endpoint/identity/daemon-process-start-time'
import * as retiredMac from '../../executable-host/macos/macos-retired-primary'
import * as macRecovery from '../../executable-host/macos/macos-retired-daemon-recovery'
import { getDaemonRuntimeDir } from '../../launch/daemon-launch-paths'
import {
  DaemonSpawner,
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath,
  publishDaemonPidFile
} from '../../launch/daemon-spawner'
import {
  currentLazyRelayClient,
  relayRuntimeDirFor
} from '../../provider-relay/lazy-relay-daemon-host'
import { DaemonServer } from '../../server/daemon-server'
import { DaemonClient } from '../../transport/client/daemon-client'
import { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import { restartDaemon } from './daemon-provider-restart'
import { getDaemonProvider, installDaemonProvider, shutdownDaemon } from './daemon-provider-state'

it.skipIf(process.platform === 'win32')(
  'recovers a confirmed hung launch and leaves its unresponsive cached relay for a separate retry',
  async () => {
    const fallback = getLocalPtyProvider()
    const dir = getDaemonRuntimeDir()
    const children: ChildProcess[] = []
    const startHung = async (runtime: string, launchNonce: string) => {
      const socket = getDaemonSocketPath(runtime)
      const token = getDaemonTokenPath(runtime)
      const record = getDaemonPidPath(runtime)
      await mkdir(runtime, { recursive: true, mode: 0o700 })
      await mkdir(dirname(socket), { recursive: true, mode: 0o700 })
      // After adoption, a replacement relay answers only the next control hello.
      const script = `
        let hellos = 0
        process.stdin.resume().once('end', () => process.exit(0))
        require('node:net').createServer(s => s.once('data', () => {
          hellos++
          const replacement = process.argv[5] === 'relay' && hellos === 3
          if (hellos <= 2 || replacement) {
            const owner = JSON.parse(require('node:fs').readFileSync(process.argv[6], 'utf8'))
            if (replacement) owner.launchNonce = 'replacement-relay'
            s.write(JSON.stringify({ ok: true, daemonIdentity: { ...owner, providerRelay: true } }) + '\\n')
          }
        })).listen(process.argv[2], () => console.log('ready'))
      `
      const child = spawn(
        process.execPath,
        ['-e', script, 'daemon-entry', socket, token, '--launch-nonce', launchNonce, record],
        { windowsHide: true }
      )
      children.push(child)
      await once(child.stdout, 'data')
      const pid = child.pid!
      publishDaemonPidFile(record, { pid, launchNonce, startedAtMs: getProcessStartedAtMs(pid) })
      return pid
    }
    const replacement = new DaemonServer({
      socketPath: getDaemonSocketPath(dir),
      tokenPath: getDaemonTokenPath(dir),
      pidPath: getDaemonPidPath(dir),
      launchNonce: 'replacement',
      hostTerminalLedgerDir: join(dir, 'terminals'),
      spawnSubprocess: () => {
        throw new Error('Unexpected session')
      },
      ptySpawnHealthCheck: async () => {}
    })
    const spawner = new DaemonSpawner({
      runtimeDir: dir,
      launcher: async (_socket, _token, _pid, _nonce, _signal, owner) => {
        if (!owner) {
          return { launchNonce: 'primary', shutdown: async () => {} }
        }
        await replacement.start()
        return { launchNonce: 'replacement', shutdown: () => replacement.shutdown() }
      }
    })
    vi.spyOn(DaemonClient.prototype, 'ensureConnected').mockImplementation(function (
      this: DaemonClient
    ) {
      return this.ensureConnectedWithin(250)
    })
    try {
      const primary = await startHung(dir, 'primary')
      const relay = await startHung(relayRuntimeDirFor(dir), 'relay')
      const adapter = new DaemonPtyAdapter(await spawner.ensureRunning())
      await adapter.establishLifecycleLease()
      installDaemonProvider(spawner, adapter)
      vi.spyOn(retiredMac, 'discoverRetiredMacPrimaries').mockResolvedValue([
        {
          protocol: 73,
          suffix: undefined,
          owner: { pid: 2000000000, startedAtMs: 1700000000000, launchNonce: 'old' }
        }
      ])
      vi.spyOn(macRecovery, 'recoverRetiredMacDaemonJob').mockResolvedValue(true)
      const preview = await restartDaemon()
      if (preview.status !== 'confirmation-required' || !preview.adoptedRelay) {
        throw new Error('Expected both daemon starts to require approval')
      }
      await expect(
        restartDaemon({
          confirmedDaemon: preview.adopted,
          confirmedRetired: preview.retired,
          confirmedRelay: { ...preview.adoptedRelay, launchNonce: 'different' }
        })
      ).rejects.toThrow('relay changed')
      const confirmed = {
        confirmedDaemon: preview.adopted,
        confirmedRetired: preview.retired,
        confirmedRelay: preview.adoptedRelay
      }
      await expect(restartDaemon(confirmed)).rejects.toThrow('different daemon')
      expect(inspectProcessLiveness(primary).status).toBe('live')
      await expect(restartDaemon(confirmed)).resolves.toEqual({ status: 'partial', killedCount: 0 })
      expect(inspectProcessLiveness(primary).status).toBe('exited')
      expect(getDaemonProvider()).not.toBe(adapter)
      expect(currentLazyRelayClient()?.getDaemonIdentity()?.pid).toBe(relay)
      await expect(
        restartDaemon({ relayOnly: true, confirmedRelay: preview.adoptedRelay })
      ).resolves.toEqual({ status: 'partial', killedCount: 0 })
      expect(inspectProcessLiveness(relay).status).toBe('live')
    } finally {
      vi.restoreAllMocks()
      for (const child of children) {
        child.kill()
      }
      await shutdownDaemon('release-after-uninstall')
      await replacement.shutdown()
      setLocalPtyProvider(fallback)
    }
  }
)
