import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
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
  KIND_EVT_DATA,
  KIND_EVT_JSON,
  RustPtyFrameDecoder,
  encodeJsonCommandFrame
} from './rust-pty-wire'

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
})
