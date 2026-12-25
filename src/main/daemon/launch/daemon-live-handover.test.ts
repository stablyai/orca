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
// Loaded up front: the code under test imports it lazily, and a cold load outlasts the wait.
import '../protocol/daemon-protocol-version'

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
  }
)
