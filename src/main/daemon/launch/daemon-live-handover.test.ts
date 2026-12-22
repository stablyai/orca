import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveRustPtyHostBinary } from '../../pty/rust-pty-host/rust-pty-binary-path'
import {
  adoptSharedRustPtyHostClient,
  configureDetachedRustPtyHost,
  getSharedRustPtyHostClient,
  shutdownSharedRustPtyHostClient
} from '../../pty/rust-pty-host/pty-backend'
import {
  ensureDetachedRustPtyHostServer,
  resolveDetachedRustPtyHostEndpoint
} from '../../pty/rust-pty-host/rust-pty-host-endpoint'
import { RustPtyHostClient } from '../../pty/rust-pty-host/rust-pty-host-client'
import { createPtySubprocess } from '../pty-subprocess/pty-subprocess'
import * as terminal from '../terminal-host/terminal-host-handover'
import { DaemonServer } from '../server/daemon-server'
import { DaemonProtocolError } from '../protocol/daemon-errors'
import { RUST_PTY_HANDOVER_PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'
import { DaemonClient } from '../transport/client/daemon-client'
import * as rustDaemonTelemetry from '../../telemetry/rust-native-daemon-telemetry'
import {
  checkCanImportHandover,
  recoverAmbiguousSameProtocolHandover,
  retireLegacyHandoverSource
} from './daemon-live-handover-rebind'
import {
  tryCrossProtocolDaemonHandover,
  trySameProtocolDaemonHandover
} from './daemon-live-handover'

describe.skipIf(process.platform === 'win32')(
  'Detached Rust PTY host & live daemon handover',
  () => {
    const tempDirs: string[] = []

    afterEach(async () => {
      configureDetachedRustPtyHost(null)
      await shutdownSharedRustPtyHostClient({ forceKill: true })
      while (tempDirs.length > 0) {
        const dir = tempDirs.pop()!
        await rm(dir, { recursive: true, force: true }).catch(() => {})
      }
    })

    it('preserves live PTYs, buffers output & mid-handover exits across controller claim', async () => {
      const bin = await resolveRustPtyHostBinary()
      if (!bin) {
        return
      }
      const dir = await mkdtemp(join(tmpdir(), 'orca-rpty-ho-'))
      tempDirs.push(dir)
      const endpoint = resolveDetachedRustPtyHostEndpoint(dir)
      await ensureDetachedRustPtyHostServer(endpoint, bin, { idleTimeoutMs: 5_000 })

      const ctrlA = await RustPtyHostClient.connectDetached({
        endpoint,
        binaryPath: bin,
        claimController: false,
        onClosed: () => {}
      })

      // Non-claim second controller must be rejected cleanly while Controller A is active.
      await expect(
        RustPtyHostClient.connectDetached({
          endpoint,
          binaryPath: bin,
          claimController: false,
          onClosed: () => {}
        })
      ).rejects.toThrow(/controller_already_connected/)

      const shellA = await ctrlA.spawnPty('/bin/sh', ['-i'], {
        cols: 80,
        rows: 24,
        env: { PATH: '/usr/bin:/bin', TERM: 'xterm-256color', PS1: 'HO> ' }
      })
      const originalPid = shellA.pid
      expect(originalPid).toBeGreaterThan(0)

      let outA = ''
      shellA.onData((chunk) => {
        outA += chunk
      })
      await vi.waitFor(() => expect(outA).toContain('HO>'), { timeout: 5_000 })

      shellA.write('export HANDOVER_TOKEN=still_alive_42\n')
      await vi.waitFor(() => expect(outA).toContain('still_alive_42'), { timeout: 5_000 })

      const fastGoMarker = join(dir, 'fast.go')
      const shellDoneMarker = join(dir, 'shell.done')

      // Spawn a fast-exit command that exits strictly DURING the handover buffering window.
      const fastA = await ctrlA.spawnPty(
        '/bin/sh',
        [
          '-c',
          `while [ ! -f "${fastGoMarker}" ]; do sleep 0.02; done; printf "MID_EXIT_🐳"; exit 7`
        ],
        {
          cols: 80,
          rows: 24
        }
      )

      // An importer still validating the previous bundle must lose even if export restarts.
      await ctrlA.prepareHandover('abandoned')
      await ctrlA.abortHandover()
      const staleClaim = () =>
        RustPtyHostClient.connectDetached({
          endpoint,
          binaryPath: bin,
          claimController: true,
          handoverId: 'abandoned',
          onClosed: () => {}
        })
      await expect(staleClaim()).rejects.toThrow('handover_expired')
      expect(await ctrlA.ping()).toBe(true)
      await ctrlA.prepareHandover('next')
      await expect(staleClaim()).rejects.toThrow('handover_expired')
      // Trigger output on shellA and release fastA while Rust is buffering.
      shellA.write(`printf "BUFFERED_LINE_99\\n"; touch "${shellDoneMarker}"\n`)
      await writeFile(fastGoMarker, 'go')
      await vi.waitFor(
        async () => {
          await access(shellDoneMarker)
          let alive = true
          try {
            process.kill(fastA.pid, 0)
          } catch {
            alive = false
          }
          expect(alive).toBe(false)
        },
        { timeout: 5_000 }
      )

      // Controller B atomically claims ownership (evicting Controller A).
      const ctrlB = await RustPtyHostClient.connectDetached({
        endpoint,
        binaryPath: bin,
        claimController: true,
        handoverId: 'next',
        startBuffered: true,
        onClosed: () => {}
      })
      expect(
        ctrlB.initialSessions.some((s) => s.ptyId === shellA.handleId && s.pid === originalPid)
      ).toBe(true)
      expect(
        ctrlB.initialExitedSessions.some((e) => e.ptyId === fastA.handleId && e.exitCode === 7)
      ).toBe(true)

      const adoptedShell = ctrlB.adoptPty({
        ptyId: shellA.handleId,
        pid: originalPid,
        cols: 80,
        rows: 24,
        shellPath: '/bin/sh',
        ptsName: shellA.ptsName
      })
      const adoptedFast = ctrlB.adoptPty({
        ptyId: fastA.handleId,
        pid: fastA.pid,
        cols: 80,
        rows: 24,
        shellPath: '/bin/sh',
        ptsName: fastA.ptsName
      })

      let outB = ''
      let fastOutB = ''
      let fastExitCode: number | null = null
      adoptedShell.onData((chunk) => {
        outB += chunk
      })
      adoptedFast.onData((chunk) => {
        fastOutB += chunk
      })
      adoptedFast.onExit(({ exitCode }) => {
        fastExitCode = exitCode
      })

      await ctrlB.resumeStream()

      // Buffered output and mid-handover exit must arrive intact with zero loss.
      await vi.waitFor(() => expect(outB).toContain('BUFFERED_LINE_99'), { timeout: 5_000 })
      await vi.waitFor(() => expect(fastOutB).toContain('MID_EXIT_🐳'), { timeout: 5_000 })
      await vi.waitFor(() => expect(fastExitCode).toBe(7), { timeout: 5_000 })

      // Verify shell environment persisted in the exact same OS process.
      adoptedShell.write('echo "CHECK=$HANDOVER_TOKEN"\n')
      await vi.waitFor(() => expect(outB).toContain('CHECK=still_alive_42'), { timeout: 5_000 })

      // Busy host must refuse shutdownIfIdle, then retire cleanly after shell exits.
      expect(await ctrlB.shutdownIfIdle()).toBe(false)
      adoptedShell.write('exit 0\n')
      await new Promise<void>((resolve) => adoptedShell.onExit(() => resolve()))
      expect(await ctrlB.shutdownIfIdle()).toBe(true)
      await ctrlA.detach().catch(() => {})
    })

    it('hands over live DaemonServer sessions across same-protocol and cross-protocol upgrades', async () => {
      const bin = await resolveRustPtyHostBinary()
      if (!bin) {
        return
      }
      const dir = await mkdtemp(join(tmpdir(), 'orca-daemon-ho-'))
      tempDirs.push(dir)
      configureDetachedRustPtyHost(dir)

      const handoverV = RUST_PTY_HANDOVER_PROTOCOL_VERSION
      const nextV = RUST_PTY_HANDOVER_PROTOCOL_VERSION + 1
      const sock69 = join(dir, `daemon-v${handoverV}.sock`)
      const tok69 = join(dir, `daemon-v${handoverV}.token`)
      const pid69 = join(dir, `daemon-v${handoverV}.pid`)
      await writeFile(pid69, JSON.stringify({ pid: process.pid }))

      const startTestDaemon = async (
        socketPath: string,
        tokenPath: string,
        protocolVersion: number
      ): Promise<DaemonServer> => {
        const server = new DaemonServer({
          socketPath,
          tokenPath,
          protocolVersion,
          hostTerminalLedgerDir: socketPath === sock69 ? join(dir, 'ledger') : undefined,
          spawnSubprocess: (opts) => createPtySubprocess(opts)
        })
        await server.start()
        return server
      }

      const daemonA = await startTestDaemon(sock69, tok69, handoverV)
      const clientA = new DaemonClient({
        socketPath: sock69,
        tokenPath: tok69,
        protocolVersion: handoverV
      })
      await clientA.ensureConnectedWithin(3_000)

      const created = await clientA.request<{ pid: number; incarnationId: string }>(
        'createOrAttach',
        {
          sessionId: 'sess-handover-1',
          cols: 80,
          rows: 24,
          env: { PATH: '/usr/bin:/bin', TERM: 'xterm-256color', PS1: 'DAEMON> ' }
        }
      )
      expect(created.pid).toBeGreaterThan(0)
      const originalPid = created.pid
      const originalIncarnation = created.incarnationId

      const extractDataPayload = (evt: unknown): string => {
        if (
          typeof evt === 'object' &&
          evt !== null &&
          'event' in evt &&
          evt.event === 'data' &&
          'payload' in evt &&
          typeof evt.payload === 'object' &&
          evt.payload !== null &&
          'data' in evt.payload &&
          typeof evt.payload.data === 'string'
        ) {
          return evt.payload.data
        }
        return ''
      }

      let outputA = ''
      clientA.onEvent((evt: unknown) => {
        outputA += extractDataPayload(evt)
      })
      await clientA.request('write', {
        sessionId: 'sess-handover-1',
        data: 'export SURVIVED_UPGRADE=yes_v69_to_v70; echo "BEFORE_HANDOVER_MARKER"\n'
      })
      await vi.waitFor(() => expect(outputA).toContain('BEFORE_HANDOVER_MARKER'), {
        timeout: 5_000
      })
      // 0a) Multi-client fence: export must decline cleanly while another client is connected.
      const blockedUpdater = new DaemonClient({
        socketPath: sock69,
        tokenPath: tok69,
        protocolVersion: handoverV
      })
      await blockedUpdater.ensureConnectedWithin(3_000)
      const blockedExport = await blockedUpdater.request<{ ok: boolean; reason?: string }>(
        'exportHandoverState',
        undefined,
        5_000
      )
      expect(blockedExport).toEqual({ ok: false, reason: 'other_clients_connected' })
      blockedUpdater.disconnect()
      clientA.disconnect()

      // 0b) Abandoned export: if the sole updater disconnects after export without importing,
      // the incumbent automatically aborts, resumes output, and accepts new work.
      const abandonedUpdater = new DaemonClient({
        socketPath: sock69,
        tokenPath: tok69,
        protocolVersion: handoverV
      })
      await abandonedUpdater.ensureConnectedWithin(3_000)
      const prepare = terminal.exportTerminalHostHandover
      const start = () => abandonedUpdater.request('exportHandoverState', undefined)
      let bundle = ''
      let second: unknown
      const spy = vi
        .spyOn(terminal, 'exportTerminalHostHandover')
        .mockImplementationOnce(async (...args) => {
          const result = await prepare(...args)
          if (result.ok) {
            bundle = result.bundlePath
            await abandonedUpdater.request('abortHandoverState', undefined)
            second = await start()
          }
          return result
        })
      const first = await start().finally(() => spy.mockRestore())
      expect(first).toEqual({ ok: false, reason: 'handover_aborted' })
      expect(second).toEqual({ ok: false, reason: 'handover_already_in_progress' })
      await expect(access(bundle)).rejects.toMatchObject({ code: 'ENOENT' })

      const completed = await abandonedUpdater.request<{ bundlePath: string }>(
        'exportHandoverState',
        undefined
      )
      const remove = terminal.removeExportedBundle
      let duringCleanup: unknown
      const removal = vi
        .spyOn(terminal, 'removeExportedBundle')
        .mockImplementationOnce(async (path) => {
          duringCleanup = await start()
          await remove(path)
        })
      await abandonedUpdater
        .request('abortHandoverState', undefined)
        .finally(() => removal.mockRestore())
      expect(duringCleanup).toEqual({ ok: false, reason: 'handover_already_in_progress' })
      await expect(access(completed.bundlePath)).rejects.toMatchObject({ code: 'ENOENT' })

      const abandonedExport = await abandonedUpdater.request<{
        ok: boolean
        bundlePath?: string
      }>('exportHandoverState', undefined, 5_000)
      expect(abandonedExport.ok).toBe(true)
      const otherBundle = join(dir, '.ho-bundle-other.json')
      await writeFile(otherBundle, 'another export')
      await access(abandonedExport.bundlePath!)
      const cleaning = Promise.withResolvers<void>()
      const resumeCleanup = Promise.withResolvers<void>()
      const cleanup = vi
        .spyOn(terminal, 'removeExportedBundle')
        .mockImplementationOnce(async (path) => {
          cleaning.resolve()
          await resumeCleanup.promise
          await remove(path)
        })
      abandonedUpdater.disconnect()
      const clientA2 = new DaemonClient({
        socketPath: sock69,
        tokenPath: tok69,
        protocolVersion: handoverV
      })
      let outputA2 = ''
      try {
        await cleaning.promise
        await clientA2.ensureConnectedWithin(3_000)
        clientA2.onEvent((evt: unknown) => {
          outputA2 += extractDataPayload(evt)
        })
        const attached = await clientA2.request<{ pid: number }>('createOrAttach', {
          sessionId: 'sess-handover-1',
          cols: 80,
          rows: 24,
          attachOnly: true
        })
        expect(attached.pid).toBe(originalPid)
      } finally {
        resumeCleanup.resolve()
        cleanup.mockRestore()
      }
      await vi.waitFor(
        async () => {
          await clientA2.request('write', {
            sessionId: 'sess-handover-1',
            data: 'echo "AFTER_ABANDONED_EXPORT"\n'
          })
          expect(outputA2).toContain('AFTER_ABANDONED_EXPORT')
        },
        { timeout: 5_000 }
      )
      await vi.waitFor(async () => {
        await expect(access(abandonedExport.bundlePath!)).rejects.toMatchObject({ code: 'ENOENT' })
      })
      await access(otherBundle)
      clientA2.disconnect()

      // 1) Same-protocol handover: succeeds on both Linux and macOS, rebinding canonical sock69.
      const staged: { server: DaemonServer | null } = { server: null }
      let launchStagedCalls = 0
      const share = join(dir, 'ledger', `${process.pid}.json`)
      await access(share)
      const detach = terminal.detachTerminalHostSessionsForHandover
      let countedAtDetach = true
      const detachSpy = vi
        .spyOn(terminal, 'detachTerminalHostSessionsForHandover')
        .mockImplementationOnce((host) => {
          countedAtDetach = existsSync(share)
          detach(host)
        })
      const handleB = await trySameProtocolDaemonHandover({
        runtimeDir: dir,
        socketPath: sock69,
        tokenPath: tok69,
        pidPath: pid69,
        protocolVersion: handoverV,
        launchStaged: async (stagingSocket, stagingToken) => {
          launchStagedCalls += 1
          staged.server = await startTestDaemon(stagingSocket, stagingToken, handoverV)
          return {
            socketPath: stagingSocket,
            tokenPath: stagingToken,
            shutdown: async () => {
              await staged.server?.shutdown()
            },
            isAlive: () => true
          }
        }
      }).finally(() => detachSpy.mockRestore())
      expect(countedAtDetach).toBe(false)
      expect(handleB?.inheritedSessions).toBe(true)
      expect(launchStagedCalls).toBe(1)
      expect(staged.server?.host.listSessions()).toHaveLength(1)
      expect(daemonA.host.listSessions()).toHaveLength(0)

      // 2) Cross-protocol handover: chains from rebound Daemon B (v69) -> Daemon C (v70).
      const sock70 = join(dir, `daemon-v${nextV}.sock`)
      const tok70 = join(dir, `daemon-v${nextV}.token`)
      const daemonC = await startTestDaemon(sock70, tok70, nextV)

      let inherited = false
      const migrated = await tryCrossProtocolDaemonHandover({
        legacy: {
          protocolVersion: handoverV,
          socketPath: sock69,
          tokenPath: tok69,
          pidPath: pid69
        },
        current: {
          protocolVersion: nextV,
          socketPath: sock70,
          tokenPath: tok70,
          onInheritedSessions: () => {
            inherited = true
          }
        }
      })

      expect(migrated).toBe('retired')
      expect(inherited).toBe(true)
      const clientC = new DaemonClient({
        socketPath: sock70,
        tokenPath: tok70,
        protocolVersion: nextV
      })
      await clientC.ensureConnectedWithin(3_000)
      let outputC = ''
      clientC.onEvent((evt: unknown) => {
        outputC += extractDataPayload(evt)
      })
      const reattached = await clientC.request<{
        isNew: boolean
        pid: number
        incarnationId: string
        snapshot: { snapshotAnsi?: string } | null
      }>('createOrAttach', {
        sessionId: 'sess-handover-1',
        cols: 80,
        rows: 24,
        attachOnly: true
      })
      expect(reattached.isNew).toBe(false)
      expect(reattached.pid).toBe(originalPid)
      expect(reattached.incarnationId).toBe(originalIncarnation)
      expect(reattached.snapshot?.snapshotAnsi).toContain('BEFORE_HANDOVER_MARKER')

      await clientC.request('write', {
        sessionId: 'sess-handover-1',
        data: 'echo "AFTER_BOTH=$SURVIVED_UPGRADE"\n'
      })
      await vi.waitFor(() => expect(outputC).toContain('AFTER_BOTH=yes_v69_to_v70'), {
        timeout: 5_000
      })
      await clientC.request('kill', { sessionId: 'sess-handover-1' })
      clientC.disconnect()

      await daemonC.shutdown()
      await staged.server?.shutdown().catch(() => {})
      await daemonA.shutdown().catch(() => {})
    })

    it('falls back to a private Rust PTY host when the detached controller is already owned', async () => {
      const bin = await resolveRustPtyHostBinary()
      if (!bin) {
        return
      }
      const dir = await mkdtemp(join(tmpdir(), 'orca-rpty-busy-'))
      tempDirs.push(dir)
      const endpoint = resolveDetachedRustPtyHostEndpoint(dir)
      await ensureDetachedRustPtyHostServer(endpoint, bin, { idleTimeoutMs: 5_000 })

      const incumbent = await RustPtyHostClient.connectDetached({
        endpoint,
        binaryPath: bin,
        claimController: false,
        onClosed: () => {}
      })
      try {
        configureDetachedRustPtyHost(dir)
        const fallback = await getSharedRustPtyHostClient()
        expect(fallback).toBeTruthy()
        expect(fallback?.isDetachedHost).toBe(false)
        expect(await fallback?.ping(3_000)).toBe(true)
        await expect(adoptSharedRustPtyHostClient(endpoint)).rejects.toThrow(
          /private host is active/
        )
        expect(await fallback?.ping(3_000)).toBe(true)

        // Pre-check RPC must decline cross-protocol handover without exporting when private host has a live session.
        const handoverV = RUST_PTY_HANDOVER_PROTOCOL_VERSION
        const nextV = RUST_PTY_HANDOVER_PROTOCOL_VERSION + 1
        const sock69 = join(dir, `daemon-v${handoverV}.sock`)
        const tok69 = join(dir, `daemon-v${handoverV}.token`)
        const pid69 = join(dir, `daemon-v${handoverV}.pid`)
        await writeFile(pid69, JSON.stringify({ pid: process.pid }))
        const sock70 = join(dir, `daemon-v${nextV}.sock`)
        const tok70 = join(dir, `daemon-v${nextV}.token`)
        const legacy = new DaemonServer({
          socketPath: sock69,
          tokenPath: tok69,
          protocolVersion: handoverV,
          spawnSubprocess: (opts) => createPtySubprocess(opts)
        })
        const current = new DaemonServer({
          socketPath: sock70,
          tokenPath: tok70,
          protocolVersion: nextV,
          spawnSubprocess: (opts) => createPtySubprocess(opts)
        })
        await legacy.start()
        await current.start()
        const curClient = new DaemonClient({
          socketPath: sock70,
          tokenPath: tok70,
          protocolVersion: nextV
        })
        const trackSpy = vi.spyOn(rustDaemonTelemetry, 'trackRustNativeDaemonLaunch')
        try {
          await curClient.ensureConnectedWithin(3_000)
          await curClient.request('createOrAttach', {
            sessionId: 'sess-private-1',
            cols: 80,
            rows: 24,
            env: { PATH: '/usr/bin:/bin', TERM: 'xterm-256color' }
          })
          const precheck = await curClient.request<{ ok: boolean; reason?: string }>(
            'canImportHandover',
            undefined,
            3_000
          )
          expect(precheck).toEqual({ ok: false, reason: 'private_host_active' })
          const reqSpy = vi.spyOn(DaemonClient.prototype, 'request')
          try {
            const migrated = await tryCrossProtocolDaemonHandover({
              legacy: {
                protocolVersion: handoverV,
                socketPath: sock69,
                tokenPath: tok69,
                pidPath: pid69
              },
              current: { protocolVersion: nextV, socketPath: sock70, tokenPath: tok70 }
            })
            expect(migrated).toBe('skipped')
            expect(reqSpy.mock.calls.some(([type]) => type === 'canImportHandover')).toBe(true)
            expect(reqSpy.mock.calls.some(([type]) => type === 'exportHandoverState')).toBe(false)
            expect(trackSpy).not.toHaveBeenCalled()
          } finally {
            reqSpy.mockRestore()
          }

          // Older adopted targets lacking canImportHandover still decline cleanly on pre-claim private_host_active without handover_failed telemetry.
          const sock69Legacy = join(dir, 'daemon-v69-legacy.sock')
          const tok69Legacy = join(dir, 'daemon-v69-legacy.token')
          const legacy2 = new DaemonServer({
            socketPath: sock69Legacy,
            tokenPath: tok69Legacy,
            protocolVersion: handoverV,
            spawnSubprocess: (opts) => createPtySubprocess(opts)
          })
          await legacy2.start()
          const otherBundle = join(dir, '.ho-bundle-unrelated.json')
          await writeFile(otherBundle, 'other')
          const staleBundlePath = join(dir, '.ho-bundle-private-host.json')
          await writeFile(
            staleBundlePath,
            `${JSON.stringify({ version: 2, killedTombstones: [], automaticSessionIds: [] })}\n${JSON.stringify({ sessionId: 'sess-legacy-1', incarnationId: 'inc-1', cols: 80, rows: 24, rustPty: { ptyId: 1, pid: 1, shellPath: '/bin/sh', shellCwd: '/' } })}\n`
          )
          const origRequest = DaemonClient.prototype.request
          const legacyTargetSpy = vi
            .spyOn(DaemonClient.prototype, 'request')
            .mockImplementation(async function (this: DaemonClient, type, payload, timeoutMs) {
              if (type === 'canImportHandover') {
                throw new DaemonProtocolError('Unknown request type: canImportHandover')
              }
              if (type === 'exportHandoverState') {
                return JSON.parse(
                  JSON.stringify({
                    ok: true,
                    bundlePath: staleBundlePath,
                    exportedCount: 1,
                    rustHostEndpoint: endpoint
                  })
                )
              }
              return await origRequest.call(this, type, payload, timeoutMs)
            })
          try {
            const migrated = await tryCrossProtocolDaemonHandover({
              legacy: {
                protocolVersion: handoverV,
                socketPath: sock69Legacy,
                tokenPath: tok69Legacy,
                pidPath: pid69
              },
              current: { protocolVersion: nextV, socketPath: sock70, tokenPath: tok70 }
            })
            expect(migrated).toBe('skipped')
            expect(
              legacyTargetSpy.mock.calls.some(([type]) => type === 'importHandoverState')
            ).toBe(true)
            expect(legacyTargetSpy.mock.calls.some(([type]) => type === 'abortHandoverState')).toBe(
              true
            )
            await expect(access(staleBundlePath)).rejects.toThrow()
            await access(otherBundle)
            expect(trackSpy).not.toHaveBeenCalled()
          } finally {
            legacyTargetSpy.mockRestore()
            await legacy2.shutdown().catch(() => {})
          }
          await curClient.request('kill', { sessionId: 'sess-private-1' })
        } finally {
          trackSpy.mockRestore()
          curClient.disconnect()
          await current.shutdown().catch(() => {})
          await legacy.shutdown().catch(() => {})
        }
      } finally {
        await shutdownSharedRustPtyHostClient({ forceKill: true })
        await incumbent.shutdownIfIdle().catch(() => {})
        await incumbent.detach().catch(() => {})
      }
    })

    it('clears the host-bound slice before returning fallback when the host closes during controller prep', async () => {
      const bin = await resolveRustPtyHostBinary()
      if (!bin) {
        return
      }
      const dir = await mkdtemp(join(tmpdir(), 'orca-rpty-close-prep-'))
      tempDirs.push(dir)
      let selectedSlice: string | null = null
      let killedDuringPrep = false
      configureDetachedRustPtyHost(dir, {
        onControllerChange: async ({ hostPid }) => {
          if (hostPid !== null) {
            selectedSlice = 'host-bound-slice'
            if (!killedDuringPrep) {
              killedDuringPrep = true
              process.kill(hostPid, 'SIGKILL')
              await vi.waitFor(() => expect(() => process.kill(hostPid, 0)).toThrow(), {
                timeout: 5_000
              })
            }
            return
          }
          selectedSlice = null
        }
      })
      try {
        const client = await getSharedRustPtyHostClient()
        expect(client).toBeNull()
        expect(killedDuringPrep).toBe(true)
        expect(selectedSlice).toBeNull()
      } finally {
        await shutdownSharedRustPtyHostClient({ forceKill: true })
      }
    })

    it('treats unknown canImportHandover as allowed, rethrows transport errors, and marks incumbent retired before recovery rebind', async () => {
      const legacyTarget = {
        request: vi.fn().mockRejectedValueOnce(new Error('Unknown request type: canImportHandover'))
      }
      expect(await checkCanImportHandover(legacyTarget)).toEqual({ ok: true })

      const brokenTarget = {
        request: vi.fn().mockRejectedValueOnce(new Error('Connection lost'))
      }
      await expect(checkCanImportHandover(brokenTarget)).rejects.toThrow(/Connection lost/)

      let retiredBeforeRebind = false
      const incumbent = {
        request: vi.fn().mockResolvedValue({ retiring: true }),
        disconnect: vi.fn()
      }
      // Empty staged daemon (e.g. macOS adoption lease holding connections.size === 2) must NOT retire incumbent.
      const emptyStaged = {
        request: vi
          .fn()
          .mockImplementation(async (type: string) =>
            type === 'canImportHandover' ? { ok: true } : { sessions: [] }
          ),
        disconnect: vi.fn()
      }
      expect(
        await recoverAmbiguousSameProtocolHandover({
          incumbent,
          stagedClient: emptyStaged,
          target: { socketPath: '/tmp/s', tokenPath: '/tmp/t', pidPath: '/tmp/p' },
          cleanupStaging: async () => {},
          onIncumbentRetiring: () => {
            retiredBeforeRebind = true
          }
        })
      ).toBe(false)
      expect(retiredBeforeRebind).toBe(false)
      expect(incumbent.request).not.toHaveBeenCalled()

      // Crashed staged daemon (canImportHandover/listSessions throws) must NOT retire incumbent.
      const crashedStaged = {
        request: vi.fn().mockRejectedValue(new Error('Connection lost')),
        disconnect: vi.fn()
      }
      expect(
        await recoverAmbiguousSameProtocolHandover({
          incumbent,
          stagedClient: crashedStaged,
          target: { socketPath: '/tmp/s', tokenPath: '/tmp/t', pidPath: '/tmp/p' },
          cleanupStaging: async () => {},
          onIncumbentRetiring: () => {
            retiredBeforeRebind = true
          }
        })
      ).toBe(false)
      expect(retiredBeforeRebind).toBe(false)
      expect(incumbent.request).not.toHaveBeenCalled()

      // In-flight import on staged daemon must NOT retire incumbent even if partial sessions exist.
      const inFlightStaged = {
        request: vi
          .fn()
          .mockImplementation(async (type: string) =>
            type === 'canImportHandover'
              ? { ok: false, reason: 'handover_import_in_progress' }
              : { sessions: [{ sessionId: 'sess-partial' }] }
          ),
        disconnect: vi.fn()
      }
      vi.useFakeTimers()
      try {
        const inFlightRecovery = recoverAmbiguousSameProtocolHandover({
          incumbent,
          stagedClient: inFlightStaged,
          target: { socketPath: '/tmp/s', tokenPath: '/tmp/t', pidPath: '/tmp/p' },
          cleanupStaging: async () => {},
          onIncumbentRetiring: () => {
            retiredBeforeRebind = true
          }
        })
        await vi.advanceTimersByTimeAsync(4_000)
        expect(await inFlightRecovery).toBe(false)
        expect(retiredBeforeRebind).toBe(false)
        expect(incumbent.request).not.toHaveBeenCalled()
      } finally {
        vi.useRealTimers()
      }

      // Positively adopted staged daemon marks incumbent retired BEFORE recovery rebind can throw.
      const stagedClient = {
        request: vi.fn().mockImplementation(async (type: string) => {
          if (type === 'canImportHandover') {
            return { ok: false, reason: 'sessions_already_open' }
          }
          if (type === 'listSessions') {
            return { sessions: [{ sessionId: 'sess-1' }] }
          }
          expect(retiredBeforeRebind).toBe(true)
          throw new Error('rebind EADDRINUSE')
        }),
        disconnect: vi.fn()
      }
      vi.useFakeTimers()
      try {
        const recovery = recoverAmbiguousSameProtocolHandover({
          incumbent,
          stagedClient,
          target: { socketPath: '/tmp/s', tokenPath: '/tmp/t', pidPath: '/tmp/p' },
          cleanupStaging: async () => {},
          onIncumbentRetiring: () => {
            retiredBeforeRebind = true
          }
        })
        const rejected = expect(recovery).rejects.toThrow(/rebind EADDRINUSE/)
        await vi.advanceTimersByTimeAsync(10_000)
        await rejected
        expect(retiredBeforeRebind).toBe(true)
      } finally {
        vi.useRealTimers()
      }
    })

    it('retireLegacyHandoverSource waits for the retiring daemon PID to exit before returning retired', async () => {
      const child = spawn(process.execPath, ['-e', 'setTimeout(() => process.exit(0), 150)'], {
        stdio: 'ignore'
      })
      const pid = child.pid!
      expect(pid).toBeGreaterThan(0)
      let disconnected = false
      try {
        const legacyClient = {
          getDaemonIdentity: () => ({
            pid,
            startedAtMs: Date.now(),
            launchNonce: 'retiring-legacy-nonce'
          }),
          request: vi.fn().mockResolvedValue({ retiring: true }),
          disconnect: vi.fn(() => void (disconnected = true)),
          isConnected: () => !disconnected
        }
        const status = await retireLegacyHandoverSource(
          legacyClient,
          { protocolVersion: 73, pidPath: '/tmp/p', tokenPath: '/tmp/t', socketPath: '/tmp/s' },
          'retiring-legacy-nonce'
        )
        expect(status).toBe('retired')
        expect(disconnected).toBe(true)
        expect(() => process.kill(pid, 0)).toThrow(/ESRCH/)
      } finally {
        try {
          child.kill('SIGKILL')
        } catch {}
      }
    })
  }
)
