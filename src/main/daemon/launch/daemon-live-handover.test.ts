import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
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
import { DaemonServer } from '../server/daemon-server'
import { DaemonClient } from '../transport/client/daemon-client'
import * as daemonLiveHandoverGate from './daemon-live-handover-gate'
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
      clientA.disconnect()

      // 1) Same-protocol handover is declined without launching a staged daemon, preserving daemonA.
      let launchStagedCalls = 0
      const handleB = await trySameProtocolDaemonHandover({
        runtimeDir: dir,
        socketPath: sock69,
        tokenPath: tok69,
        pidPath: pid69,
        protocolVersion: 69,
        launchStaged: async () => {
          launchStagedCalls += 1
          return null
        }
      })
      expect(handleB).toBeNull()
      expect(launchStagedCalls).toBe(0)
      expect(daemonA.host.listSessions()).toHaveLength(1)

      // 2) Cross-protocol handover: declined on Linux (preserving daemonA), unchanged on macOS.
      const sock70 = join(dir, 'daemon-v70.sock')
      const tok70 = join(dir, 'daemon-v70.token')
      const daemonC = await startTestDaemon(sock70, tok70, 70)

      const migrated = await tryCrossProtocolDaemonHandover({
        legacy: { protocolVersion: 69, socketPath: sock69, tokenPath: tok69, pidPath: pid69 },
        current: { protocolVersion: 70, socketPath: sock70, tokenPath: tok70 }
      })

      if (process.platform === 'linux') {
        expect(migrated).toBe(false)
        expect(daemonA.host.listSessions()).toHaveLength(1)
        const clientStillA = new DaemonClient({
          socketPath: sock69,
          tokenPath: tok69,
          protocolVersion: 69
        })
        await clientStillA.ensureConnectedWithin(3_000)
        await clientStillA.request('kill', { sessionId: 'sess-handover-1' })
        clientStillA.disconnect()
      } else {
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
      }

      await daemonC.shutdown()
      await daemonA.shutdown().catch(() => {})
    })

    it('keeps all live sessions on the old daemon when handover import fails before the claim', async () => {
      const bin = await resolveRustPtyHostBinary()
      if (!bin) {
        return
      }
      const dir = await mkdtemp(join(tmpdir(), 'orca-daemon-ho-preclaim-'))
      tempDirs.push(dir)
      configureDetachedRustPtyHost(dir)

      const sock69 = join(dir, 'daemon-v69.sock')
      const tok69 = join(dir, 'daemon-v69.token')
      const pid69 = join(dir, 'daemon-v69.pid')
      const sock70 = join(dir, 'daemon-v70.sock')
      const tok70 = join(dir, 'daemon-v70.token')

      const daemonA = new DaemonServer({
        socketPath: sock69,
        tokenPath: tok69,
        protocolVersion: 69,
        spawnSubprocess: (opts) => createPtySubprocess(opts)
      })
      const daemonC = new DaemonServer({
        socketPath: sock70,
        tokenPath: tok70,
        protocolVersion: 70,
        spawnSubprocess: (opts) => createPtySubprocess(opts)
      })
      await daemonA.start()
      await daemonC.start()

      const gateSpy = vi
        .spyOn(daemonLiveHandoverGate, 'liveHandoverDeclineReason')
        .mockReturnValue(null)
      const originalRequest = DaemonClient.prototype.request
      const requestSpy = vi
        .spyOn(DaemonClient.prototype, 'request')
        .mockImplementation(async function (this: DaemonClient, type, payload, timeoutMs, signal) {
          const result = await originalRequest.call(this, type, payload, timeoutMs, signal)
          if (
            type === 'exportHandoverState' &&
            typeof result === 'object' &&
            result !== null &&
            'ok' in result &&
            result.ok === true &&
            'bundlePath' in result &&
            typeof result.bundlePath === 'string'
          ) {
            const raw = await readFile(result.bundlePath, 'utf8')
            await writeFile(result.bundlePath, raw.slice(0, Math.max(1, raw.length - 20)), 'utf8')
          }
          return result
        })

      try {
        const clientA = new DaemonClient({
          socketPath: sock69,
          tokenPath: tok69,
          protocolVersion: 69
        })
        await clientA.ensureConnectedWithin(3_000)

        const created = await clientA.request<{ pid: number; incarnationId: string }>(
          'createOrAttach',
          {
            sessionId: 'sess-before-claim',
            cols: 80,
            rows: 24,
            env: { PATH: '/usr/bin:/bin', TERM: 'xterm-256color', PS1: 'PRE> ' }
          }
        )
        let outA = ''
        clientA.onEvent((evt: unknown) => {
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
            outA += evt.payload.data
          }
        })
        await clientA.request('write', {
          sessionId: 'sess-before-claim',
          data: 'export PRE_CLAIM_TOKEN=still_old_1; echo "READY_PRE"\n'
        })
        await vi.waitFor(() => expect(outA).toContain('READY_PRE'), { timeout: 5_000 })
        clientA.disconnect()

        const migrated = await tryCrossProtocolDaemonHandover({
          legacy: { protocolVersion: 69, socketPath: sock69, tokenPath: tok69, pidPath: pid69 },
          current: { protocolVersion: 70, socketPath: sock70, tokenPath: tok70 }
        })
        expect(migrated).toBe(false)
        expect(daemonA.host.listSessions()).toHaveLength(1)
        expect(daemonC.host.listSessions()).toHaveLength(0)

        const verifyA = new DaemonClient({
          socketPath: sock69,
          tokenPath: tok69,
          protocolVersion: 69
        })
        await verifyA.ensureConnectedWithin(3_000)
        let verifyOut = ''
        verifyA.onEvent((evt: unknown) => {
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
            verifyOut += evt.payload.data
          }
        })
        const reattached = await verifyA.request<{
          isNew: boolean
          pid: number
          incarnationId: string
        }>('createOrAttach', {
          sessionId: 'sess-before-claim',
          cols: 80,
          rows: 24,
          attachOnly: true
        })
        expect(reattached.isNew).toBe(false)
        expect(reattached.pid).toBe(created.pid)
        expect(reattached.incarnationId).toBe(created.incarnationId)

        await verifyA.request('write', {
          sessionId: 'sess-before-claim',
          data: 'echo "AFTER_PRE=$PRE_CLAIM_TOKEN"\n'
        })
        await vi.waitFor(() => expect(verifyOut).toContain('AFTER_PRE=still_old_1'), {
          timeout: 5_000
        })
        await verifyA.request('kill', { sessionId: 'sess-before-claim' })
        verifyA.disconnect()
      } finally {
        requestSpy.mockRestore()
        gateSpy.mockRestore()
        await daemonC.shutdown().catch(() => {})
        await daemonA.shutdown().catch(() => {})
      }
    })

    it('rolls forward on the new daemon when output hydration or stream resume fails after the claim', async () => {
      const bin = await resolveRustPtyHostBinary()
      if (!bin) {
        return
      }
      const dir = await mkdtemp(join(tmpdir(), 'orca-daemon-ho-postclaim-'))
      tempDirs.push(dir)
      configureDetachedRustPtyHost(dir)

      const sock69 = join(dir, 'daemon-v69.sock')
      const tok69 = join(dir, 'daemon-v69.token')
      const pid69 = join(dir, 'daemon-v69.pid')
      const sock70 = join(dir, 'daemon-v70.sock')
      const tok70 = join(dir, 'daemon-v70.token')

      const daemonA = new DaemonServer({
        socketPath: sock69,
        tokenPath: tok69,
        protocolVersion: 69,
        spawnSubprocess: (opts) => createPtySubprocess(opts)
      })
      const daemonC = new DaemonServer({
        socketPath: sock70,
        tokenPath: tok70,
        protocolVersion: 70,
        spawnSubprocess: (opts) => createPtySubprocess(opts)
      })
      await daemonA.start()
      await daemonC.start()

      const gateSpy = vi
        .spyOn(daemonLiveHandoverGate, 'liveHandoverDeclineReason')
        .mockReturnValue(null)
      let exportedBundlePath: string | null = null
      let exportedEndpoint: unknown = null
      const originalRequest = DaemonClient.prototype.request
      const requestSpy = vi
        .spyOn(DaemonClient.prototype, 'request')
        .mockImplementation(async function (this: DaemonClient, type, payload, timeoutMs, signal) {
          const result = await originalRequest.call(this, type, payload, timeoutMs, signal)
          if (
            type === 'exportHandoverState' &&
            typeof result === 'object' &&
            result !== null &&
            'ok' in result &&
            result.ok === true &&
            'bundlePath' in result &&
            typeof result.bundlePath === 'string'
          ) {
            exportedBundlePath = result.bundlePath
            exportedEndpoint = 'rustHostEndpoint' in result ? result.rustHostEndpoint : null
            const lines = (await readFile(result.bundlePath, 'utf8')).trim().split('\n')
            const mutated = lines.map((line, index) => {
              if (index === 0) {
                return line
              }
              const parsed: unknown = JSON.parse(line)
              if (
                typeof parsed === 'object' &&
                parsed !== null &&
                'sessionId' in parsed &&
                parsed.sessionId === 'sess-bad-output'
              ) {
                return JSON.stringify({ ...parsed, output: null })
              }
              return line
            })
            await writeFile(result.bundlePath, `${mutated.join('\n')}\n`, 'utf8')
          }
          return result
        })

      const originalResume = RustPtyHostClient.prototype.resumeStream
      let resumeCalls = 0
      const resumeSpy = vi
        .spyOn(RustPtyHostClient.prototype, 'resumeStream')
        .mockImplementation(async function (this: RustPtyHostClient, timeoutMs) {
          resumeCalls += 1
          if (resumeCalls === 1) {
            throw new Error('transient resume failure')
          }
          return originalResume.call(this, timeoutMs)
        })

      const originalConnectDetached = RustPtyHostClient.connectDetached
      let claimCalls = 0
      const connectSpy = vi
        .spyOn(RustPtyHostClient, 'connectDetached')
        .mockImplementation(async (params) => {
          if (params.claimController) {
            claimCalls += 1
          }
          return originalConnectDetached(params)
        })

      try {
        const clientA = new DaemonClient({
          socketPath: sock69,
          tokenPath: tok69,
          protocolVersion: 69
        })
        await clientA.ensureConnectedWithin(3_000)

        const good = await clientA.request<{ pid: number; incarnationId: string }>(
          'createOrAttach',
          {
            sessionId: 'sess-good',
            cols: 80,
            rows: 24,
            env: { PATH: '/usr/bin:/bin', TERM: 'xterm-256color', PS1: 'GOOD> ' }
          }
        )
        const bad = await clientA.request<{ pid: number; incarnationId: string }>(
          'createOrAttach',
          {
            sessionId: 'sess-bad-output',
            cols: 80,
            rows: 24,
            env: { PATH: '/usr/bin:/bin', TERM: 'xterm-256color', PS1: 'BAD> ' }
          }
        )

        const outputsA: Record<string, string> = { 'sess-good': '', 'sess-bad-output': '' }
        clientA.onEvent((evt: unknown) => {
          if (
            typeof evt === 'object' &&
            evt !== null &&
            'event' in evt &&
            evt.event === 'data' &&
            'sessionId' in evt &&
            typeof evt.sessionId === 'string' &&
            'payload' in evt &&
            typeof evt.payload === 'object' &&
            evt.payload !== null &&
            'data' in evt.payload &&
            typeof evt.payload.data === 'string'
          ) {
            outputsA[evt.sessionId] = (outputsA[evt.sessionId] ?? '') + evt.payload.data
          }
        })
        await clientA.request('write', {
          sessionId: 'sess-good',
          data: 'export GOOD_TOKEN=alive_good; printf "GOOD_%s\\n" "BEFORE"\n'
        })
        await clientA.request('write', {
          sessionId: 'sess-bad-output',
          data: 'export BAD_TOKEN=alive_bad; printf "BAD_%s\\n" "BEFORE"\n'
        })
        await vi.waitFor(
          () => {
            expect(outputsA['sess-good']).toContain('GOOD_BEFORE')
            expect(outputsA['sess-bad-output']).toContain('BAD_BEFORE')
          },
          { timeout: 5_000 }
        )
        clientA.disconnect()

        const migrated = await tryCrossProtocolDaemonHandover({
          legacy: { protocolVersion: 69, socketPath: sock69, tokenPath: tok69, pidPath: pid69 },
          current: { protocolVersion: 70, socketPath: sock70, tokenPath: tok70 }
        })
        expect(migrated).toBe(true)
        expect(resumeCalls).toBe(2)
        expect(claimCalls).toBe(1)
        expect(daemonA.host.listSessions()).toHaveLength(0)

        const clientC = new DaemonClient({
          socketPath: sock70,
          tokenPath: tok70,
          protocolVersion: 70
        })
        await clientC.ensureConnectedWithin(3_000)

        // A repeated import for the same bundle returns the cached result without claiming again.
        const repeatImport = await clientC.request<{
          ok: true
          importedCount: number
          failedCount: number
        }>('importHandoverState', {
          bundlePath: exportedBundlePath,
          rustHostEndpoint: exportedEndpoint
        })
        expect(repeatImport).toEqual({ ok: true, importedCount: 2, failedCount: 0 })
        expect(claimCalls).toBe(1)

        const outputsC: Record<string, string> = { 'sess-good': '', 'sess-bad-output': '' }
        clientC.onEvent((evt: unknown) => {
          if (
            typeof evt === 'object' &&
            evt !== null &&
            'event' in evt &&
            evt.event === 'data' &&
            'sessionId' in evt &&
            typeof evt.sessionId === 'string' &&
            'payload' in evt &&
            typeof evt.payload === 'object' &&
            evt.payload !== null &&
            'data' in evt.payload &&
            typeof evt.payload.data === 'string'
          ) {
            outputsC[evt.sessionId] = (outputsC[evt.sessionId] ?? '') + evt.payload.data
          }
        })

        const goodAttached = await clientC.request<{
          isNew: boolean
          pid: number
          incarnationId: string
          snapshot: { snapshotAnsi?: string } | null
        }>('createOrAttach', {
          sessionId: 'sess-good',
          cols: 80,
          rows: 24,
          attachOnly: true
        })
        expect(goodAttached.isNew).toBe(false)
        expect(goodAttached.pid).toBe(good.pid)
        expect(goodAttached.incarnationId).toBe(good.incarnationId)
        expect(goodAttached.snapshot?.snapshotAnsi).toContain('GOOD_BEFORE')

        const badAttached = await clientC.request<{
          isNew: boolean
          pid: number
          incarnationId: string
          snapshot: { snapshotAnsi?: string } | null
        }>('createOrAttach', {
          sessionId: 'sess-bad-output',
          cols: 80,
          rows: 24,
          attachOnly: true
        })
        expect(badAttached.isNew).toBe(false)
        expect(badAttached.pid).toBe(bad.pid)
        expect(badAttached.incarnationId).toBe(bad.incarnationId)
        expect(badAttached.snapshot?.snapshotAnsi ?? '').not.toContain('BAD_BEFORE')

        await clientC.request('write', {
          sessionId: 'sess-good',
          data: 'echo "AFTER_GOOD=$GOOD_TOKEN"\n'
        })
        await clientC.request('write', {
          sessionId: 'sess-bad-output',
          data: 'echo "AFTER_BAD=$BAD_TOKEN"\n'
        })
        await vi.waitFor(
          () => {
            expect(outputsC['sess-good']).toContain('AFTER_GOOD=alive_good')
            expect(outputsC['sess-bad-output']).toContain('AFTER_BAD=alive_bad')
          },
          { timeout: 5_000 }
        )

        await clientC.request('kill', { sessionId: 'sess-good' })
        await clientC.request('kill', { sessionId: 'sess-bad-output' })
        clientC.disconnect()
      } finally {
        connectSpy.mockRestore()
        resumeSpy.mockRestore()
        requestSpy.mockRestore()
        gateSpy.mockRestore()
        await daemonC.shutdown().catch(() => {})
        await daemonA.shutdown().catch(() => {})
      }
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
      } finally {
        await shutdownSharedRustPtyHostClient({ forceKill: true })
        await incumbent.shutdownIfIdle().catch(() => {})
        await incumbent.detach().catch(() => {})
      }
    })
  }
)
