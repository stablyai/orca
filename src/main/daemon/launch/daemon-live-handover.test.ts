import { access, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveRustPtyHostBinary } from '../../pty/rust-pty-host/rust-pty-binary-path'
import {
  configureDetachedRustPtyHost,
  shutdownSharedRustPtyHostClient
} from '../../pty/rust-pty-host/pty-backend'
import {
  ensureDetachedRustPtyHostServer,
  resolveDetachedRustPtyHostEndpoint
} from '../../pty/rust-pty-host/rust-pty-host-endpoint'
import { RustPtyHostClient } from '../../pty/rust-pty-host/rust-pty-host-client'
import { createPtySubprocess } from '../pty-subprocess/pty-subprocess'
import { DaemonServer } from '../server/daemon-server'
import { DaemonClient } from '../transport/client/daemon-client'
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
      const bin = await resolveRustPtyHostBinary(undefined, { useRustPtyHost: true })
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
      const bin = await resolveRustPtyHostBinary(undefined, { useRustPtyHost: true })
      if (!bin) {
        return
      }
      const dir = await mkdtemp(join(tmpdir(), 'orca-daemon-ho-'))
      tempDirs.push(dir)
      configureDetachedRustPtyHost(dir)
      await writeFile(
        join(dir, '.bash_profile'),
        "unset HISTFILE; unset PROMPT_COMMAND; PS0=''; PS1='DAEMON> '\n"
      )

      const sock69 = join(dir, 'daemon-v69.sock')
      const tok69 = join(dir, 'daemon-v69.token')
      const pid69 = join(dir, 'daemon-v69.pid')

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
          useRustPtyHost: true,
          shellOverride: '/bin/bash',
          env: {
            HOME: dir,
            SHELL: '/bin/bash',
            PATH: '/usr/bin:/bin',
            TERM: 'xterm-256color',
            PS1: 'DAEMON> '
          }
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
      clientA.disconnect()

      // 1) Same-protocol handover: daemonA (v69) -> daemonB (v69) + atomic rebind onto canonical sock69.
      let daemonB: DaemonServer | undefined
      const handleB = await trySameProtocolDaemonHandover({
        runtimeDir: dir,
        socketPath: sock69,
        tokenPath: tok69,
        pidPath: pid69,
        protocolVersion: 69,
        launchStaged: async (stagingSocket, stagingToken) => {
          const started = await startTestDaemon(stagingSocket, stagingToken, 69)
          daemonB = started
          return { shutdown: () => started.shutdown() }
        }
      })
      expect(handleB).toBeTruthy()
      expect(daemonA.host.listSessions()).toHaveLength(0)

      // Verify canonical v69 socket now serves the exact same shell + scrollback + incarnationId.
      const clientB = new DaemonClient({
        socketPath: sock69,
        tokenPath: tok69,
        protocolVersion: 69
      })
      await clientB.ensureConnectedWithin(3_000)
      const listedB = await clientB.request<{
        sessions: { sessionId: string; pid: number; incarnationId: string; isAlive: boolean }[]
      }>('listSessions', undefined)
      expect(listedB.sessions).toHaveLength(1)
      expect(listedB.sessions[0].pid).toBe(originalPid)
      expect(listedB.sessions[0].incarnationId).toBe(originalIncarnation)
      expect(listedB.sessions[0].isAlive).toBe(true)

      const snapB = await clientB.request<{ snapshot: { snapshotAnsi?: string } | null }>(
        'getSnapshot',
        {
          sessionId: 'sess-handover-1'
        }
      )
      expect(snapB.snapshot?.snapshotAnsi).toContain('BEFORE_HANDOVER_MARKER')
      clientB.disconnect()

      // 2) Cross-protocol handover: daemonB (v69) -> daemonC (v70).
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

      // Confirm the exact shell process is still interactive and kept its env across BOTH handovers!
      await clientC.request('write', {
        sessionId: 'sess-handover-1',
        data: 'echo "AFTER_BOTH=$SURVIVED_UPGRADE"\n'
      })
      await vi.waitFor(() => expect(outputC).toContain('AFTER_BOTH=yes_v69_to_v70'), {
        timeout: 5_000
      })

      expect(outputC).not.toContain('orca-shell-lifecycle;')
      await vi.waitFor(
        async () => {
          const observed = await clientC.request<{ shellLifecycle?: { phase: string } }>(
            'inspectProcess',
            {
              sessionId: 'sess-handover-1',
              expectedIncarnationId: originalIncarnation,
              includeShellLifecycle: true
            }
          )
          expect(observed.shellLifecycle?.phase).toBe('prompt')
        },
        { timeout: 5_000 }
      )

      // Cleanly kill shell and tear down daemonC + detached Rust host.
      await clientC.request('kill', { sessionId: 'sess-handover-1' })
      clientC.disconnect()
      await daemonC.shutdown()
      await daemonB?.shutdown().catch(() => {})
      await daemonA.shutdown().catch(() => {})
      handleB?.releaseAdoptionLease?.()
    })
  }
)
