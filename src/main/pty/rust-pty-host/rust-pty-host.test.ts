import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { RustPtyRpcChannel } from './rust-pty-rpc-channel'
import {
  isRustPtyHostEnabled,
  probeRustPtyHostBinary,
  resolveRustPtyHostBinary
} from './rust-pty-binary-path'
import {
  getLastRustPtyHostLaunchStatus,
  getSharedRustPtyHostClient,
  shutdownSharedRustPtyHostClient
} from './pty-backend'
import {
  isRustPtyHostFailureCached,
  recordRustPtyHostFailureBackoff,
  resetRustPtyHostFailureCache
} from './rust-pty-launch-status'
import {
  KIND_EVT_DATA,
  KIND_EVT_JSON,
  MAX_SESSION_META_BYTES,
  RustPtyFrameDecoder,
  buildRustPtySpawnPayload,
  encodeJsonCommandFrame
} from './rust-pty-wire'
import {
  ensureDetachedRustPtyHostServer,
  parseDetachedHelloResult,
  resolveDetachedRustPtyHostEndpoint
} from './rust-pty-host-endpoint'
import { RustPtyHostClient } from './rust-pty-host-client'

describe('RustPtyFrameDecoder', () => {
  it('reassembles arbitrarily split frames and preserves binary payloads', () => {
    const decoder = new RustPtyFrameDecoder()
    const jsonPayload = Buffer.from(JSON.stringify({ id: 1, ok: true }), 'utf8')
    const jsonHeader = Buffer.alloc(5)
    jsonHeader.writeUInt32BE(jsonPayload.length, 0)
    jsonHeader.writeUInt8(KIND_EVT_JSON, 4)

    const dataBytes = Buffer.from('hello 🐳 world', 'utf8')
    const dataPayload = Buffer.alloc(8 + dataBytes.length)
    dataPayload.writeUInt32BE(9, 0)
    dataPayload.writeInt32BE(4242, 4)
    dataBytes.copy(dataPayload, 8)
    const dataHeader = Buffer.alloc(5)
    dataHeader.writeUInt32BE(dataPayload.length, 0)
    dataHeader.writeUInt8(KIND_EVT_DATA, 4)

    const combined = Buffer.concat([jsonHeader, jsonPayload, dataHeader, dataPayload])
    const decoded: ReturnType<RustPtyFrameDecoder['push']> = []
    for (let i = 0; i < combined.length; i += 3) {
      decoded.push(...decoder.push(combined.subarray(i, i + 3)))
    }

    expect(decoded).toHaveLength(2)
    expect(decoded[0]).toEqual({ kind: 'json', value: { id: 1, ok: true } })
    expect(decoded[1]).toEqual({
      kind: 'data',
      ptyId: 9,
      fgPgid: 4242,
      data: dataBytes
    })
    expect(encodeJsonCommandFrame({ op: 'ping' }).readUInt8(4)).toBe(0x01)
  })

  it('defers Buffer.concat until a full multi-chunk frame arrives', () => {
    const decoder = new RustPtyFrameDecoder()
    const payload = Buffer.from(
      JSON.stringify({ id: 7, ok: true, payload: { dataBase64: 'A'.repeat(699_052) } }),
      'utf8'
    )
    const header = Buffer.alloc(5)
    header.writeUInt32BE(payload.length, 0)
    header.writeUInt8(KIND_EVT_JSON, 4)
    const frame = Buffer.concat([header, payload])

    const concatSpy = vi.spyOn(Buffer, 'concat')
    try {
      const decoded: ReturnType<RustPtyFrameDecoder['push']> = []
      for (let i = 0; i < frame.length; i += 16 * 1024) {
        decoded.push(...decoder.push(frame.subarray(i, Math.min(frame.length, i + 16 * 1024))))
      }
      expect(decoded).toHaveLength(1)
      expect(concatSpy).toHaveBeenCalledTimes(1)
    } finally {
      concatSpy.mockRestore()
    }
  })

  it('splits 64 KiB outbound write frames on UTF-8 code-point boundaries', () => {
    const frames: Buffer[] = []
    const sink = new Writable({
      write(chunk, _enc, cb) {
        frames.push(Buffer.from(chunk))
        cb()
      }
    })
    const channel = new RustPtyRpcChannel(sink, () => false)
    const payload = `${'a'.repeat(65535)}中`
    channel.sendChunkedWrite(1, payload)

    expect(frames).toHaveLength(2)
    const firstData = frames[0]!.subarray(9)
    const secondData = frames[1]!.subarray(9)
    expect(firstData.length).toBe(65535)
    expect(secondData.toString('utf8')).toBe('中')
    expect(Buffer.concat([firstData, secondData]).toString('utf8')).toBe(payload)
  })

  it('encodes optional bounded meta on spawn payloads and parses it from hello snapshots', () => {
    const withMeta = buildRustPtySpawnPayload({
      ptyId: 1,
      file: '/bin/sh',
      args: [],
      cols: 80,
      rows: 24,
      options: { meta: '{"sessionId":"s1"}' },
      activeProcessLimit: null
    })
    expect(withMeta.meta).toBe('{"sessionId":"s1"}')

    const withoutMeta = buildRustPtySpawnPayload({
      ptyId: 2,
      file: '/bin/sh',
      args: [],
      cols: 80,
      rows: 24,
      options: {},
      activeProcessLimit: null
    })
    expect('meta' in withoutMeta).toBe(false)

    expect(() =>
      buildRustPtySpawnPayload({
        ptyId: 3,
        file: '/bin/sh',
        args: [],
        cols: 80,
        rows: 24,
        options: { meta: 'x'.repeat(MAX_SESSION_META_BYTES + 1) },
        activeProcessLimit: null
      })
    ).toThrow(RangeError)

    const hello = parseDetachedHelloResult({
      controllerEpoch: 2,
      nextPtyId: 4,
      pid: 999,
      sessions: [
        {
          ptyId: 1,
          pid: 100,
          cols: 80,
          rows: 24,
          isAlive: true,
          fgPgid: 100,
          hasJob: false,
          usesSystemConpty: false,
          meta: '{"sessionId":"s1"}'
        },
        {
          ptyId: 2,
          pid: 101,
          cols: 80,
          rows: 24,
          isAlive: true,
          fgPgid: 101,
          hasJob: false,
          usesSystemConpty: false
        }
      ],
      exitedSessions: []
    })
    expect(hello?.sessions[0]?.meta).toBe('{"sessionId":"s1"}')
    expect(hello?.sessions[1]?.meta).toBeUndefined()
  })
})

describe.skipIf(process.platform === 'win32')('RustPtyHostClient live bridge', () => {
  const prevRustPtyHostEnv = process.env.ORCA_USE_RUST_PTY_HOST

  afterAll(async () => {
    await shutdownSharedRustPtyHostClient()
    if (prevRustPtyHostEnv === undefined) {
      delete process.env.ORCA_USE_RUST_PTY_HOST
    } else {
      process.env.ORCA_USE_RUST_PTY_HOST = prevRustPtyHostEnv
    }
  })

  it('is enabled by default and honors ORCA_USE_RUST_PTY_HOST=0 opt-out', async () => {
    delete process.env.ORCA_USE_RUST_PTY_HOST
    expect(isRustPtyHostEnabled()).toBe(true)

    process.env.ORCA_USE_RUST_PTY_HOST = '0'
    expect(isRustPtyHostEnabled()).toBe(false)
    expect(await resolveRustPtyHostBinary()).toBeNull()

    process.env.ORCA_USE_RUST_PTY_HOST = '1'
    expect(isRustPtyHostEnabled()).toBe(true)
    delete process.env.ORCA_USE_RUST_PTY_HOST
  })

  it('requires --version handshake in probeRustPtyHostBinary instead of trusting file access', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rust-pty-probe-'))
    try {
      const validBin = join(dir, 'valid-host')
      writeFileSync(validBin, '#!/bin/sh\necho "orca-terminal-host 0.1.0"\n')
      chmodSync(validBin, 0o755)

      const bogusBin = join(dir, 'bogus-host')
      writeFileSync(bogusBin, '#!/bin/sh\necho "not-orca-host 1.0.0"\n')
      chmodSync(bogusBin, 0o755)

      const failingBin = join(dir, 'failing-host')
      writeFileSync(failingBin, '#!/bin/sh\nexit 1\n')
      chmodSync(failingBin, 0o755)

      const hangingBin = join(dir, 'hanging-host')
      writeFileSync(hangingBin, '#!/bin/sh\nexec sleep 30\n')
      chmodSync(hangingBin, 0o755)

      expect(await probeRustPtyHostBinary(validBin)).toBe('ready')
      expect(await probeRustPtyHostBinary(bogusBin)).toBe('failed')
      expect(await probeRustPtyHostBinary(failingBin)).toBe('failed')
      expect(await probeRustPtyHostBinary(join(dir, 'missing'))).toBe('failed')
      // A probe that never answered proves nothing, so it must not read as a broken binary.
      expect(await probeRustPtyHostBinary(hangingBin, 200)).toBe('unanswered')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('spawns fast-exit and interactive PTYs with exact output, UTF-8, resize, and exit codes', async () => {
    delete process.env.ORCA_USE_RUST_PTY_HOST
    const bin = await resolveRustPtyHostBinary()
    if (!bin) {
      // Native Rust binary is built and tested by rust-native.yml; JS-only CI shards skip the live bridge check.
      return
    }
    const client = await getSharedRustPtyHostClient()
    expect(client).toBeTruthy()
    expect(getLastRustPtyHostLaunchStatus()).toMatchObject({
      outcome: 'launched',
      reason: 'ok'
    })
    if (!client) {
      return
    }
    // Setting ORCA_USE_RUST_PTY_HOST=0 stops routing new terminals to the live shared client without tearing it down.
    process.env.ORCA_USE_RUST_PTY_HOST = '0'
    expect(await getSharedRustPtyHostClient()).toBeNull()
    expect(getLastRustPtyHostLaunchStatus()).toMatchObject({
      outcome: 'fallback_node',
      reason: 'disabled_env'
    })
    delete process.env.ORCA_USE_RUST_PTY_HOST

    // Fast-exit command verifies early-event buffering never drops immediate exit frames.
    const fast = await client.spawnPty('/bin/sh', ['-c', 'printf "FAST_UTF8_🐳"; exit 3'], {
      cols: 80,
      rows: 24
    })
    let fastOut = ''
    fast.onData((chunk) => {
      fastOut += chunk
    })
    const fastExit = await new Promise<{ exitCode: number; signal?: number }>((resolve) => {
      fast.onExit(resolve)
    })
    expect(fastOut).toContain('FAST_UTF8_🐳')
    expect(fastExit.exitCode).toBe(3)

    // Interactive PTY verifies ptsName, live fgPgid, fencedWrite, resize, and clean exit.
    const sh = await client.spawnPty('/bin/sh', ['-i'], {
      cols: 88,
      rows: 26,
      env: { PATH: '/usr/bin:/bin', TERM: 'xterm-256color', PS1: 'SH> ' }
    })
    expect(sh.pid).toBeGreaterThan(0)
    expect(sh.ptsName?.startsWith('/dev/')).toBe(true)

    let out = ''
    sh.onData((chunk) => {
      out += chunk
    })
    const waitFor = async (needle: string): Promise<void> => {
      await vi.waitFor(
        () => {
          expect(out).toContain(needle)
        },
        { timeout: 5_000 }
      )
    }

    await waitFor('SH>')
    const liveFg = await sh.getForegroundProcessGroupAsync()
    expect(liveFg).toBeGreaterThan(0)
    expect(sh.getForegroundProcessGroup()).toBe(liveFg)

    sh.resize(120, 35)
    sh.write('stty size\n')
    await vi.waitFor(
      () => {
        const sizeIdx = out.indexOf('35 120')
        expect(sizeIdx).toBeGreaterThanOrEqual(0)
        // Wait for /bin/sh to reclaim foreground PGID from stty before calling fencedWrite.
        expect(out.slice(sizeIdx + '35 120'.length)).toContain('SH>')
      },
      { timeout: 5_000 }
    )

    sh.fencedWrite((liveFg ?? 1) + 999_999, 'echo FENCE_BLOCKED\n')
    sh.fencedWrite(liveFg ?? 1, 'echo FENCE_PASSED\n')
    await waitFor('FENCE_PASSED')
    expect(out).not.toContain('FENCE_BLOCKED')

    const exitPromise = new Promise<{ exitCode: number; signal?: number }>((resolve) => {
      sh.onExit(resolve)
    })
    sh.write('exit 0\n')
    const exitInfo = await exitPromise
    expect(exitInfo.exitCode).toBe(0)

    // Explicit `name` injects TERM without mutating caller env.
    const callerEnv: Record<string, string> = { PATH: '/usr/bin:/bin' }
    const termProc = await client.spawnPty('/bin/sh', ['-c', 'printf "TERM=%s" "$TERM"'], {
      cols: 80,
      rows: 24,
      name: 'xterm-kitty',
      env: callerEnv
    })
    expect(callerEnv.TERM).toBeUndefined()
    let termOut = ''
    termProc.onData((chunk) => {
      termOut += chunk
    })
    await new Promise<{ exitCode: number; signal?: number }>((resolve) => {
      termProc.onExit(resolve)
    })
    expect(termOut).toContain('TERM=xterm-kitty')
  })

  it('round-trips session meta and getReplayBuffer over a detached host', async () => {
    delete process.env.ORCA_USE_RUST_PTY_HOST
    const bin = await resolveRustPtyHostBinary()
    if (!bin) {
      return
    }
    const dir = mkdtempSync(join(tmpdir(), 'rust-pty-replay-'))
    const endpoint = resolveDetachedRustPtyHostEndpoint(dir)
    let ctrlA: RustPtyHostClient | null = null
    let ctrlB: RustPtyHostClient | null = null
    try {
      await ensureDetachedRustPtyHostServer(endpoint, bin, { idleTimeoutMs: 5_000 })
      ctrlA = await RustPtyHostClient.connectDetached({
        endpoint,
        binaryPath: bin,
        claimController: false,
        onClosed: () => {}
      })
      const meta = JSON.stringify({ sessionId: 'replay-test-1' })
      const ptyA = await ctrlA.spawnPty(
        '/bin/sh',
        ['-c', 'printf "PRE_DROP_REPLAY_MARKER\\n"; sleep 30'],
        { cols: 80, rows: 24, meta }
      )
      let outA = ''
      ptyA.onData((chunk) => {
        outA += chunk
      })
      await vi.waitFor(() => expect(outA).toContain('PRE_DROP_REPLAY_MARKER'), { timeout: 5_000 })

      await ctrlA.prepareHandover('replay')
      ctrlB = await RustPtyHostClient.connectDetached({
        endpoint,
        binaryPath: bin,
        claimController: true,
        handoverId: 'replay',
        startBuffered: true,
        onClosed: () => {}
      })
      const summary = ctrlB.initialSessions.find((s) => s.ptyId === ptyA.handleId)
      expect(summary?.meta).toBe(meta)

      const replay = await ctrlB.getReplayBuffer(ptyA.handleId)
      expect(replay.toString('utf8')).toContain('PRE_DROP_REPLAY_MARKER')
      await ctrlB.resumeStream()
      await ctrlB.shutdown()
      ctrlB = null
    } finally {
      if (ctrlB && !ctrlB.isClosed) {
        await ctrlB.shutdown().catch(() => {})
      }
      if (ctrlA && !ctrlA.isClosed) {
        await ctrlA.detach().catch(() => {})
      }
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('recovers immediately after a single startup timeout without 60s lockout, but caches after two consecutive timeouts or any hard spawn error', async () => {
    delete process.env.ORCA_USE_RUST_PTY_HOST
    const bin = await resolveRustPtyHostBinary()
    if (!bin) {
      return
    }
    await shutdownSharedRustPtyHostClient()
    const realPing = RustPtyHostClient.prototype.ping
    let injectedPingError: Error | null = null
    const pingSpy = vi
      .spyOn(RustPtyHostClient.prototype, 'ping')
      .mockImplementation(async function (this: RustPtyHostClient, timeoutMs?: number) {
        if (injectedPingError) {
          throw injectedPingError
        }
        return await realPing.call(this, timeoutMs)
      })
    try {
      // 1) Single transient startup timeout across all candidates: falls back once with
      //    startup_timeout/rpc_timeout, does NOT enter disabled_after_failure, and succeeds immediately after.
      injectedPingError = new Error('orca-terminal-host request 1 timed out')
      expect(await getSharedRustPtyHostClient()).toBeNull()
      expect(getLastRustPtyHostLaunchStatus()).toMatchObject({
        outcome: 'fallback_node',
        reason: 'startup_timeout',
        detail: 'rpc_timeout'
      })

      injectedPingError = null
      const recovered = await getSharedRustPtyHostClient()
      expect(recovered).not.toBeNull()
      expect(getLastRustPtyHostLaunchStatus()).toMatchObject({
        outcome: 'launched',
        reason: 'ok'
      })
      // Close the recovered client directly (WITHOUT shutdownSharedRustPtyHostClient) so we prove
      // the successful launch itself reset consecutiveTimeoutFailures before the next single timeout.
      await recovered!.shutdown()
      injectedPingError = new Error('orca-terminal-host request 1 timed out')
      expect(await getSharedRustPtyHostClient()).toBeNull()
      expect(getLastRustPtyHostLaunchStatus()).toMatchObject({
        outcome: 'fallback_node',
        reason: 'startup_timeout',
        detail: 'rpc_timeout'
      })
      expect(isRustPtyHostFailureCached()).toBe(false)

      // 2) Second consecutive startup timeout trips the 60s disabled_after_failure cache.
      expect(await getSharedRustPtyHostClient()).toBeNull()
      injectedPingError = null
      expect(await getSharedRustPtyHostClient()).toBeNull()
      expect(getLastRustPtyHostLaunchStatus()).toMatchObject({
        outcome: 'fallback_node',
        reason: 'disabled_after_failure'
      })
      await shutdownSharedRustPtyHostClient()

      // 3) Hard binary error (non-timeout) trips disabled_after_failure immediately on the first failure.
      injectedPingError = new Error('orca-terminal-host exited (code=1)')
      expect(await getSharedRustPtyHostClient()).toBeNull()
      expect(getLastRustPtyHostLaunchStatus()).toMatchObject({
        outcome: 'fallback_node',
        reason: 'spawn_error',
        detail: 'exited_early'
      })
      injectedPingError = null
      expect(await getSharedRustPtyHostClient()).toBeNull()
      expect(getLastRustPtyHostLaunchStatus()).toMatchObject({
        outcome: 'fallback_node',
        reason: 'disabled_after_failure'
      })
    } finally {
      pingSpy.mockRestore()
      await shutdownSharedRustPtyHostClient()
    }
  })
})

describe('Rust PTY host failure backoff state machine', () => {
  it('decays isolated startup timeouts across the 60s window and expires the failure cache after cooldown', () => {
    resetRustPtyHostFailureCache()
    try {
      // Single timeout at t=0 does not cache.
      recordRustPtyHostFailureBackoff(true, 0)
      expect(isRustPtyHostFailureCached(0)).toBe(false)

      // Isolated timeout >=60s later decays the counter and still does not cache.
      recordRustPtyHostFailureBackoff(true, 60_000)
      expect(isRustPtyHostFailureCached(60_000)).toBe(false)

      // Second consecutive timeout within 60s caches for 60_000ms, then expires cleanly.
      recordRustPtyHostFailureBackoff(true, 70_000)
      expect(isRustPtyHostFailureCached(129_999)).toBe(true)
      expect(isRustPtyHostFailureCached(130_000)).toBe(false)

      // Post-expiry counter was reset, so a single new timeout does not immediately re-cache.
      recordRustPtyHostFailureBackoff(true, 130_500)
      expect(isRustPtyHostFailureCached(130_500)).toBe(false)

      // Hard non-timeout failure caches immediately for 60_000ms.
      recordRustPtyHostFailureBackoff(false, 200_000)
      expect(isRustPtyHostFailureCached(259_999)).toBe(true)

      // Direct post-expiry recording without an intervening cache check still normalizes the expired window.
      recordRustPtyHostFailureBackoff(true, 260_000)
      expect(isRustPtyHostFailureCached(260_000)).toBe(false)
      recordRustPtyHostFailureBackoff(true, 265_000)
      expect(isRustPtyHostFailureCached(265_000)).toBe(true)
    } finally {
      resetRustPtyHostFailureCache()
    }
  })
})
