import { access, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, assert, describe, expect, it, type TestContext, vi } from 'vitest'
import type { RustPtyHandle } from '../../pty/rust-pty-host/rust-pty-handle'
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
import {
  createTerminalHostScopeController,
  readTerminalHostOwnerFile,
  terminalHostOwnerFilePath,
  writeTerminalHostOwnerFile
} from '../process-scopes/terminal-host-scope'
import { createPtySubprocess } from '../pty-subprocess/pty-subprocess'
import { DaemonServer } from '../server/daemon-server'
import { DaemonProtocolError } from '../protocol/daemon-errors'
import { DaemonClient } from '../transport/client/daemon-client'
import * as rustDaemonTelemetry from '../../telemetry/rust-native-daemon-telemetry'
import {
  checkCanImportHandover,
  recoverAmbiguousSameProtocolHandover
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

      // Freeze streaming at an exact causal barrier.
      await ctrlA.prepareHandover()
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

      const sock69 = join(dir, 'daemon-v69.sock')
      const tok69 = join(dir, 'daemon-v69.token')
      const pid69 = join(dir, 'daemon-v69.pid')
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
          spawnSubprocess: (opts) => createPtySubprocess(opts)
        })
        await server.start()
        return server
      }

      const daemonA = await startTestDaemon(sock69, tok69, 69)
      const clientA = new DaemonClient({
        socketPath: sock69,
        tokenPath: tok69,
        protocolVersion: 69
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
        protocolVersion: 69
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
        protocolVersion: 69
      })
      await abandonedUpdater.ensureConnectedWithin(3_000)
      const abandonedExport = await abandonedUpdater.request<{
        ok: boolean
        bundlePath?: string
      }>('exportHandoverState', undefined, 5_000)
      expect(abandonedExport.ok).toBe(true)
      abandonedUpdater.disconnect()
      const clientA2 = new DaemonClient({
        socketPath: sock69,
        tokenPath: tok69,
        protocolVersion: 69
      })
      await clientA2.ensureConnectedWithin(3_000)
      let outputA2 = ''
      clientA2.onEvent((evt: unknown) => {
        outputA2 += extractDataPayload(evt)
      })
      await clientA2.request('createOrAttach', {
        sessionId: 'sess-handover-1',
        cols: 80,
        rows: 24,
        attachOnly: true
      })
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
      if (abandonedExport.bundlePath) {
        await rm(abandonedExport.bundlePath, { force: true })
      }
      clientA2.disconnect()

      // 1) Same-protocol handover: succeeds on both Linux and macOS, rebinding canonical sock69.
      const staged: { server: DaemonServer | null } = { server: null }
      let launchStagedCalls = 0
      const handleB = await trySameProtocolDaemonHandover({
        runtimeDir: dir,
        socketPath: sock69,
        tokenPath: tok69,
        pidPath: pid69,
        protocolVersion: 69,
        launchStaged: async (stagingSocket, stagingToken) => {
          launchStagedCalls += 1
          staged.server = await startTestDaemon(stagingSocket, stagingToken, 69)
          return {
            socketPath: stagingSocket,
            tokenPath: stagingToken,
            shutdown: async () => {
              await staged.server?.shutdown()
            },
            isAlive: () => true
          }
        }
      })
      expect(handleB).not.toBeNull()
      expect(launchStagedCalls).toBe(1)
      expect(staged.server?.host.listSessions()).toHaveLength(1)
      expect(daemonA.host.listSessions()).toHaveLength(0)

      // 2) Cross-protocol handover: chains from rebound Daemon B (v69) -> Daemon C (v70).
      const sock70 = join(dir, 'daemon-v70.sock')
      const tok70 = join(dir, 'daemon-v70.token')
      const daemonC = await startTestDaemon(sock70, tok70, 70)

      const migrated = await tryCrossProtocolDaemonHandover({
        legacy: { protocolVersion: 69, socketPath: sock69, tokenPath: tok69, pidPath: pid69 },
        current: { protocolVersion: 70, socketPath: sock70, tokenPath: tok70 }
      })

      expect(migrated).toBe(true)
      const clientC = new DaemonClient({
        socketPath: sock70,
        tokenPath: tok70,
        protocolVersion: 70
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

    describe.skipIf(process.platform !== 'linux')('scoped host recovery', () => {
      const shellArgs = ['-c', 'read value && test "$value" = reattached']

      async function checkReattachment(client: RustPtyHostClient, shell: RustPtyHandle) {
        const session = client.initialSessions.find((s) => s.ptyId === shell.handleId)
        assert(session)
        expect(session.pid).toBe(shell.pid)
        const adopted = client.adoptPty({ ...session, shellPath: '/bin/sh' })
        const exit = new Promise<number>((resolve) =>
          adopted.onExit(({ exitCode }) => resolve(exitCode))
        )
        adopted.write('reattached\n')
        expect(await exit).toBe(0)
      }

      async function existingHost(ctx: TestContext, state: (pid: number) => string) {
        const bin = await resolveRustPtyHostBinary()
        if (!bin) {
          return ctx.skip('requires orca-terminal-host')
        }
        const dir = await mkdtemp(join(tmpdir(), 'orca-rpty-stop-'))
        tempDirs.push(dir)
        const endpoint = resolveDetachedRustPtyHostEndpoint(dir)
        const pid = await ensureDetachedRustPtyHostServer(endpoint, bin, { idleTimeoutMs: 5_000 })
        assert(pid)
        const ownerFilePath = terminalHostOwnerFilePath(dir)
        const oldScope = 'orca-terminal-host-old.scope'
        await writeTerminalHostOwnerFile(ownerFilePath, 'orca-daemon-old.scope', oldScope)
        const logs: string[] = []
        const controller = createTerminalHostScopeController({
          daemonScope: 'orca-daemon-new.scope',
          ownerFilePath,
          readScopeUnit: async (host) => (host === pid ? oldScope : 'orca-terminal-host-new.scope'),
          setSliceHost: () => {},
          log: (event) => logs.push(event),
          run: async () => ({
            code: 0,
            timedOut: false,
            stdout: `Id=${oldScope}\n${state(pid)}\n\nId=orca_ptys_orca_terminal_host_old.slice\nActiveState=active\nJob=\n`
          })
        })
        configureDetachedRustPtyHost(dir, {
          ...controller,
          wrapLaunch: (program, args) => ({ program, args })
        })
        return { endpoint, pid, ownerFilePath, logs }
      }

      it('relaunches a detached host after a queued stop and can hand it over again', async (ctx) => {
        const { endpoint, pid, ownerFilePath } = await existingHost(ctx, (oldPid) => {
          // Finish draining the test host only once the replacement has connected.
          process.kill(oldPid, 'SIGTERM')
          return 'ActiveState=active\nJob=123'
        })
        const replacement = await getSharedRustPtyHostClient()
        assert(replacement?.isDetachedHost)
        expect(replacement.hostPid).not.toBe(pid)
        expect(await readTerminalHostOwnerFile(ownerFilePath)).toEqual({
          ownerScope: 'orca-daemon-new.scope',
          hostScope: 'orca-terminal-host-new.scope'
        })
        const shell = await replacement.spawnPty('/bin/sh', shellArgs)
        await replacement.prepareHandover()
        const imported = await adoptSharedRustPtyHostClient(endpoint, { claimController: true })
        expect(imported.hostPid).toBe(replacement.hostPid)
        await imported.resumeStream()
        await checkReattachment(imported, shell)
      })

      it('reattaches a surviving shell when neither unit has a job', async (ctx) => {
        const { endpoint, pid } = await existingHost(ctx, () => 'ActiveState=active\nJob=')
        const old = await RustPtyHostClient.connectDetached({ endpoint, onClosed: () => {} })
        const shell = await old.spawnPty('/bin/sh', shellArgs)
        await old.detach()
        const replacement = await getSharedRustPtyHostClient()
        try {
          assert(replacement)
          expect(replacement.hostPid).toBe(pid)
          await checkReattachment(replacement, shell)
        } finally {
          if (replacement?.hostPid !== pid) {
            const orphan = await RustPtyHostClient.connectDetached({ endpoint, onClosed: () => {} })
            await orphan.shutdown()
          }
        }
      })

      it('logs and falls back to a private host if deactivation never finishes', async (ctx) => {
        const observed = Promise.withResolvers<void>()
        const { endpoint, logs } = await existingHost(ctx, () => {
          vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
          observed.resolve()
          return 'ActiveState=deactivating\nJob='
        })
        const candidate = getSharedRustPtyHostClient()
        try {
          await Promise.race([observed.promise, candidate])
          if (vi.isFakeTimers()) {
            await vi.advanceTimersByTimeAsync(6_500)
          }
        } finally {
          vi.useRealTimers()
        }
        const replacement = await candidate
        const old = await RustPtyHostClient.connectDetached({ endpoint, onClosed: () => {} })
        await old.shutdown()
        expect(logs).toContain('terminal-host-retirement-timeout')
        expect(replacement?.isDetachedHost).toBe(false)
        expect(await replacement?.ping()).toBe(true)
      })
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
        const sock69 = join(dir, 'daemon-v69.sock')
        const tok69 = join(dir, 'daemon-v69.token')
        const pid69 = join(dir, 'daemon-v69.pid')
        await writeFile(pid69, JSON.stringify({ pid: process.pid }))
        const sock70 = join(dir, 'daemon-v70.sock')
        const tok70 = join(dir, 'daemon-v70.token')
        const legacy = new DaemonServer({
          socketPath: sock69,
          tokenPath: tok69,
          protocolVersion: 69,
          spawnSubprocess: (opts) => createPtySubprocess(opts)
        })
        const current = new DaemonServer({
          socketPath: sock70,
          tokenPath: tok70,
          protocolVersion: 70,
          spawnSubprocess: (opts) => createPtySubprocess(opts)
        })
        await legacy.start()
        await current.start()
        const curClient = new DaemonClient({
          socketPath: sock70,
          tokenPath: tok70,
          protocolVersion: 70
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
                protocolVersion: 69,
                socketPath: sock69,
                tokenPath: tok69,
                pidPath: pid69
              },
              current: { protocolVersion: 70, socketPath: sock70, tokenPath: tok70 }
            })
            expect(migrated).toBe(false)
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
            protocolVersion: 69,
            spawnSubprocess: (opts) => createPtySubprocess(opts)
          })
          await legacy2.start()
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
                protocolVersion: 69,
                socketPath: sock69Legacy,
                tokenPath: tok69Legacy,
                pidPath: pid69
              },
              current: { protocolVersion: 70, socketPath: sock70, tokenPath: tok70 }
            })
            expect(migrated).toBe(false)
            expect(
              legacyTargetSpy.mock.calls.some(([type]) => type === 'importHandoverState')
            ).toBe(true)
            expect(legacyTargetSpy.mock.calls.some(([type]) => type === 'abortHandoverState')).toBe(
              true
            )
            await expect(access(staleBundlePath)).rejects.toThrow()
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
  }
)
