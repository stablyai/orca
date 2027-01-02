import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'esbuild'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveRustPtyHostBinary } from '../../pty/rust-pty-host/rust-pty-binary-path'
import {
  configureDetachedRustPtyHost,
  getActiveRustPtyHostClient,
  shutdownSharedRustPtyHostClient
} from '../../pty/rust-pty-host/pty-backend'
import { RustPtyHostClient } from '../../pty/rust-pty-host/rust-pty-host-client'
import { createPtySubprocess } from '../pty-subprocess/pty-subprocess'
import { DaemonServer } from '../server/daemon-server'
import { createTerminalHostScopeController } from '../process-scopes/terminal-host-scope'
import { SessionLaunchNote } from '../sessions/session-launch-note'
import { DaemonClient } from '../transport/client/daemon-client'
import { RUST_PTY_HANDOVER_PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'
import * as daemonLiveHandoverGate from './daemon-live-handover-gate'
import { tryCrossProtocolDaemonHandover } from './daemon-live-handover'

it('keeps a replacement first recognized after input from inheriting full access', () => {
  const launch = new SessionLaunchNote()
  const arm = { launchToken: 'original', launchConfig: { agentArgs: '--yolo', agentEnv: {} } }
  launch.change({ arm })
  launch.observeStartupOutput(21, 10)
  launch.observeStartupOutput(22, 10)
  launch.observeStartupOutput(10, 10)
  launch.beforeInput()
  launch.observeJob(arm, 33)
  expect(launch.forHandover?.handoverPgid).toBe(22)
})

const transferredNote = {
  launchToken: 'token',
  handoverPgid: 22,
  launchConfig: { agentArgs: '--yolo', agentEnv: {} }
}

function reattach(client: DaemonClient, sessionId: string) {
  return client.request<{
    isNew: boolean
    pid: number
    incarnationId: string
    snapshot: { snapshotAnsi?: string } | null
    launchNote?: unknown
  }>('createOrAttach', { sessionId, cols: 80, rows: 24, attachOnly: true })
}

describe.skipIf(process.platform === 'win32')(
  'Live daemon handover pre-claim rejection and post-claim roll-forward (STA-25153)',
  () => {
    const tempDirs: string[] = []

    afterEach(async () => {
      await shutdownSharedRustPtyHostClient({ forceKill: true })
      configureDetachedRustPtyHost(null)
      for (const dir of tempDirs.splice(0)) {
        await rm(dir, { recursive: true, force: true }).catch(() => {})
      }
    })

    it('keeps all live sessions on the old daemon when handover import fails before the claim', async () => {
      const bin = await resolveRustPtyHostBinary()
      if (!bin) {
        return
      }
      const dir = await mkdtemp(join(tmpdir(), 'orca-daemon-ho-preclaim-'))
      tempDirs.push(dir)
      configureDetachedRustPtyHost(dir)

      const handoverV = RUST_PTY_HANDOVER_PROTOCOL_VERSION
      const nextV = RUST_PTY_HANDOVER_PROTOCOL_VERSION + 1
      const sock69 = join(dir, `daemon-v${handoverV}.sock`)
      const tok69 = join(dir, `daemon-v${handoverV}.token`)
      const pid69 = join(dir, `daemon-v${handoverV}.pid`)
      const sock70 = join(dir, `daemon-v${nextV}.sock`)
      const tok70 = join(dir, `daemon-v${nextV}.token`)

      const daemonA = new DaemonServer({
        socketPath: sock69,
        tokenPath: tok69,
        protocolVersion: handoverV,
        spawnSubprocess: (opts) => createPtySubprocess(opts)
      })
      const daemonC = new DaemonServer({
        socketPath: sock70,
        tokenPath: tok70,
        protocolVersion: nextV,
        spawnSubprocess: (opts) => createPtySubprocess(opts)
      })
      await daemonA.start()
      await daemonC.start()

      const gateSpy = vi
        .spyOn(daemonLiveHandoverGate, 'liveHandoverDeclineReason')
        .mockResolvedValue(null)
      const originalRequest: DaemonClient['request'] = Object.getOwnPropertyDescriptor(
        DaemonClient.prototype,
        'request'
      )?.value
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
          protocolVersion: handoverV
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
          legacy: {
            protocolVersion: handoverV,
            socketPath: sock69,
            tokenPath: tok69,
            pidPath: pid69
          },
          current: { protocolVersion: nextV, socketPath: sock70, tokenPath: tok70 }
        })
        expect(migrated).toBe('skipped')
        expect(daemonA.host.listSessions()).toHaveLength(1)
        expect(daemonC.host.listSessions()).toHaveLength(0)

        const verifyA = new DaemonClient({
          socketPath: sock69,
          tokenPath: tok69,
          protocolVersion: handoverV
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
        const reattached = await reattach(verifyA, 'sess-before-claim')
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
      let ownershipChecked = false
      let retired = false
      configureDetachedRustPtyHost(dir, {
        isOwnedByAnotherDaemon: async () => {
          ownershipChecked = true
          return false
        }
      })

      const handoverV = RUST_PTY_HANDOVER_PROTOCOL_VERSION
      const nextV = RUST_PTY_HANDOVER_PROTOCOL_VERSION + 1
      const sock69 = join(dir, `daemon-v${handoverV}.sock`)
      const tok69 = join(dir, `daemon-v${handoverV}.token`)
      const pid69 = join(dir, `daemon-v${handoverV}.pid`)
      const sock70 = join(dir, `daemon-v${nextV}.sock`)
      const tok70 = join(dir, `daemon-v${nextV}.token`)

      const daemonA = new DaemonServer({
        socketPath: sock69,
        tokenPath: tok69,
        protocolVersion: handoverV,
        onRpcShutdown: () => {
          retired = true
        },
        spawnSubprocess: (opts) => createPtySubprocess(opts)
      })
      const daemonC = new DaemonServer({
        socketPath: sock70,
        tokenPath: tok70,
        protocolVersion: nextV,
        spawnSubprocess: (opts) => createPtySubprocess(opts)
      })
      await daemonA.start()
      await daemonC.start()

      const gateSpy = vi
        .spyOn(daemonLiveHandoverGate, 'liveHandoverDeclineReason')
        .mockResolvedValue(null)
      let exportedBundlePath: string | null = null
      let exportedEndpoint: unknown = null
      const originalRequest: DaemonClient['request'] = Object.getOwnPropertyDescriptor(
        DaemonClient.prototype,
        'request'
      )?.value
      const requestSpy = vi
        .spyOn(DaemonClient.prototype, 'request')
        .mockImplementation(async function (this: DaemonClient, type, payload, timeoutMs, signal) {
          if (type === 'completeHandoverRetirement') {
            // Lose the request before delivery and replace the published identity.
            await writeFile(pid69, 'replacement')
            await writeFile(tok69, 'replacement')
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
            throw new Error('retirement request lost')
          }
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
            await expect(
              this.request('setLaunchNote', { sessionId: 'sess-good', change: { retire: 'token' } })
            ).rejects.toThrow('Daemon temporarily unavailable')
            exportedEndpoint = 'rustHostEndpoint' in result ? result.rustHostEndpoint : null
            const lines = (await readFile(result.bundlePath, 'utf8')).trim().split('\n')
            const mutated = lines.map((line, index) => {
              if (index === 0) {
                return line
              }
              const parsed: unknown = JSON.parse(line)
              if (typeof parsed !== 'object' || parsed === null || !('sessionId' in parsed)) {
                return line
              }
              // Older daemons leave the launch note out.
              return JSON.stringify(
                parsed.sessionId === 'sess-bad-output'
                  ? { ...parsed, output: null, launchNote: undefined }
                  : { ...parsed, launchNote: transferredNote }
              )
            })
            await writeFile(result.bundlePath, `${mutated.join('\n')}\n`, 'utf8')
          }
          return result
        })

      const originalResume: RustPtyHostClient['resumeStream'] = Object.getOwnPropertyDescriptor(
        RustPtyHostClient.prototype,
        'resumeStream'
      )?.value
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

      const originalConnectDetached = RustPtyHostClient.connectDetached.bind(RustPtyHostClient)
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
          protocolVersion: handoverV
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
          legacy: {
            protocolVersion: handoverV,
            socketPath: sock69,
            tokenPath: tok69,
            pidPath: pid69
          },
          current: { protocolVersion: nextV, socketPath: sock70, tokenPath: tok70 }
        })
        expect(migrated).toBe('unknown')
        await vi.waitFor(() => expect(ownershipChecked).toBe(true))
        await vi.advanceTimersByTimeAsync(22_000)
        vi.useRealTimers()
        await vi.waitFor(() => expect(retired).toBe(true))
        expect(await readFile(pid69, 'utf8')).toBe('replacement')
        expect(await readFile(tok69, 'utf8')).toBe('replacement')
        expect(resumeCalls).toBe(2)
        expect(claimCalls).toBe(1)
        expect(daemonA.host.listSessions()).toHaveLength(0)

        const clientC = new DaemonClient({
          socketPath: sock70,
          tokenPath: tok70,
          protocolVersion: nextV
        })
        await clientC.ensureConnectedWithin(3_000)

        // A failing unrelated bundle must not evict an earlier bundle's cached receipt.
        await expect(
          clientC.request('importHandoverState', {
            bundlePath: join(dir, '.ho-bundle-bogus.json'),
            rustHostEndpoint: exportedEndpoint
          })
        ).rejects.toThrow()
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

        const goodAttached = await reattach(clientC, 'sess-good')
        expect(goodAttached.isNew).toBe(false)
        expect(goodAttached.pid).toBe(good.pid)
        expect(goodAttached.incarnationId).toBe(good.incarnationId)
        expect(goodAttached.snapshot?.snapshotAnsi).toContain('GOOD_BEFORE')
        expect(goodAttached.launchNote).toEqual(transferredNote)

        const badAttached = await reattach(clientC, 'sess-bad-output')
        expect(badAttached.isNew).toBe(false)
        expect(badAttached.pid).toBe(bad.pid)
        expect(badAttached.incarnationId).toBe(bad.incarnationId)
        expect(badAttached.snapshot?.snapshotAnsi ?? '').not.toContain('BAD_BEFORE')
        // Null tells main that nothing proves the launch, so a typed agent inherits no options.
        expect(badAttached.launchNote).toBeNull()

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
        vi.useRealTimers()
        connectSpy.mockRestore()
        resumeSpy.mockRestore()
        requestSpy.mockRestore()
        gateSpy.mockRestore()
        await daemonC.shutdown().catch(() => {})
        await daemonA.shutdown().catch(() => {})
      }
    })

    // Two daemons must never own one shell, and no line of output may be lost or repeated.
    it.each([
      { stopAt: 'claimed', successor: 'killed' },
      { stopAt: 'claimed', successor: 'killed with the app' },
      { stopAt: 'resumed', successor: 'killed' },
      { stopAt: 'connection-lost', successor: 'resumed first' },
      { stopAt: 'connection-lost', successor: 'resumed meanwhile' },
      { stopAt: 'connection-lost', successor: 'resumed last' }
    ])(
      'takes its terminals back from a successor stopped at "$stopAt" and $successor',
      async ({ stopAt, successor }) => {
        const bin = await resolveRustPtyHostBinary()
        if (!bin) {
          return
        }
        const dir = await mkdtemp(join(tmpdir(), 'orca-daemon-ho-back-'))
        tempDirs.push(dir)
        const ownerFilePath = join(dir, 'owner')
        configureDetachedRustPtyHost(
          dir,
          createTerminalHostScopeController({
            daemonScope: null,
            ownerId: 'source',
            ownerFilePath,
            setSliceHost: () => {},
            log: () => {},
            readScopeUnit: async () => null
          })
        )
        const version = RUST_PTY_HANDOVER_PROTOCOL_VERSION
        const endpoint = { socketPath: join(dir, 'd.sock'), tokenPath: join(dir, 'd.token') }
        const source = new DaemonServer({
          ...endpoint,
          protocolVersion: version,
          spawnSubprocess: (opts) => createPtySubprocess(opts)
        })
        await source.start()
        const client = new DaemonClient({ ...endpoint, protocolVersion: version })
        let child: ChildProcessWithoutNullStreams | null = null
        try {
          await client.ensureConnectedWithin(3_000)
          const env = { PATH: '/usr/bin:/bin', TERM: 'xterm-256color', PS1: '' }
          const shell = { cols: 200, rows: 24, env, shellOverride: '/bin/sh' }
          let output = ''
          client.onEvent((event: unknown) => {
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this daemon's own event frames.
            const { sessionId, payload } = event as {
              sessionId?: string
              payload?: { data?: string }
            }
            output += sessionId === 'counter' ? (payload?.data ?? '') : ''
          })
          await client.request('createOrAttach', { sessionId: 'counter', ...shell })
          await client.request('createOrAttach', { sessionId: 'exits', ...shell })
          // Ended through the host alone, as on Windows; elsewhere a session also signals its pid.
          const closed = await getActiveRustPtyHostClient()?.spawnPty('/bin/sh', [], { env })
          const write = (sessionId: string, data: string): Promise<unknown> =>
            client.request('write', { sessionId, data: `${data}\n` })
          await write('exits', `while [ ! -f ${dir}/go ]; do sleep 0.02; done; exit 7`)
          await write(
            'counter',
            'i=0; while [ $i -lt 400 ]; do i=$((i+1)); echo "N$i."; sleep 0.01; done'
          )
          await vi.waitFor(() => expect(output).toContain('N5.'), { timeout: 5_000 })

          const exported = await client.request<{ bundlePath: string; rustHostEndpoint: unknown }>(
            'exportHandoverState',
            { targetProtocolVersion: version }
          )
          const successorPath = join(dir, 'successor.cjs')
          await build({
            entryPoints: [join(import.meta.dirname, 'daemon-handover-successor.test-fixture.ts')],
            outfile: successorPath,
            bundle: true,
            platform: 'node',
            format: 'cjs',
            external: ['electron', 'node-pty', '*.node'],
            logLevel: 'silent'
          })
          child = spawn(process.execPath, [
            successorPath,
            stopAt,
            dir,
            ownerFilePath,
            exported.bundlePath,
            JSON.stringify(exported.rustHostEndpoint)
          ])
          const running = child
          let said = ''
          running.stdout.on('data', (chunk) => (said += chunk))
          running.stderr.on('data', (chunk) => (said += chunk))
          if (stopAt === 'claimed') {
            // Blocks this daemon, so it ends a terminal before it can see that the host dropped it.
            const deadline = Date.now() + 10_000
            while (!existsSync(join(dir, 'stopped')) && Date.now() < deadline) {
              Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)
            }
            expect(getActiveRustPtyHostClient()?.isClosed).toBe(false)
            if (successor === 'killed with the app') {
              // The app's end can be seen before the host's cut-off; nobody else asks for the terminals.
              const handover = Reflect.get(source, 'handover')
              handover.onClientDisconnected(Reflect.get(handover, 'lease').clientId)
            }
            closed?.kill()
            // An older size than the one asked for below.
            source.host.resize('counter', 90, 20)
          }
          await vi.waitFor(() => expect(said).toContain('stopped'), { timeout: 10_000 })
          if (stopAt !== 'claimed') {
            closed?.kill()
          }
          running.kill('SIGSTOP')
          const wake = (): void => {
            running.stdin.write('go\n')
            running.kill('SIGCONT')
          }
          await writeFile(join(dir, 'go'), '')
          const resized = client.request('resize', { sessionId: 'counter', cols: 120, rows: 30 })

          const abort = (): Promise<unknown> => client.request('abortHandoverState', undefined)
          const ownsHost = (): boolean => getActiveRustPtyHostClient() !== null
          if (successor === 'killed') {
            await Promise.all([abort(), abort()])
            expect(ownsHost()).toBe(false)
            // A restarted app asks this first; a spawn for it would take the host's only connection.
            expect(await client.request('ptySpawnHealth', undefined)).toEqual({
              healthy: true,
              coverage: 'handshake'
            })
            running.kill('SIGKILL')
          } else if (successor === 'resumed first') {
            wake()
            await vi.waitFor(() => expect(said).toContain('refused'), { timeout: 10_000 })
          }
          if (successor === 'killed with the app') {
            running.kill('SIGKILL')
          }
          const back =
            successor === 'killed with the app' ? undefined : Promise.all([abort(), abort()])
          if (successor === 'resumed meanwhile') {
            wake()
          }
          await back
          await vi.waitFor(() => expect(ownsHost()).toBe(true), { timeout: 10_000 })
          if (successor === 'resumed last') {
            wake()
          }
          if (!successor.startsWith('killed')) {
            await vi.waitFor(() => expect(said).toContain('refused, holds host: false'), {
              timeout: 10_000
            })
          }

          await resized
          await vi.waitFor(() => expect(closed?.hasExited).toBe(true))
          await vi.waitFor(() => expect(output).toContain('N400.'), { timeout: 15_000 })
          await write('counter', 'stty size')
          await vi.waitFor(() => expect(output).toContain('30 120'), { timeout: 5_000 })
          expect(output).not.toContain('WRONG_DAEMON')
          const lines = [...output.matchAll(/N(\d+)\./g)].map((match) => Number(match[1]))
          expect(new Set(lines).size).toBe(lines.length)
          if (stopAt !== 'resumed') {
            expect(lines).toHaveLength(400)
          }
          await vi.waitFor(() =>
            expect(source.host.listSessions().map((s) => s.sessionId)).toEqual(['counter'])
          )
          // ast-grep-ignore: test-no-real-time-wait -- the owner recheck runs 1 s later and must change nothing
          await new Promise((resolve) => setTimeout(resolve, 1_200))
          expect(await readFile(ownerFilePath, 'utf8')).toMatch(/^daemon-source pid:\d+\n$/)
        } finally {
          child?.kill('SIGKILL')
          client.disconnect()
          await source.shutdown().catch(() => {})
        }
      },
      40_000
    )
  }
)
