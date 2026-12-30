import os from 'node:os'
import type * as pty from 'node-pty'
import { createRequire } from 'node:module'
import { windowsComSpec } from '@orca/process-host/windows-system-binary'
import { assignHostProcessToKillOnCloseJob } from '../../windows/windows-pty-job'
import { spawnWithSystemConptyFallback } from '../../windows/bundled-conpty-fallback'
import {
  getSharedRustPtyHostClient,
  isDetachedRustPtyHostOwnedByAnotherDaemon
} from '../../pty/rust-pty-host/pty-backend'
import { isRustPtyHostEnabled } from '../../pty/rust-pty-host/rust-pty-binary-path'
import { isBunStandaloneRuntime } from '#shared/runtime/bun-compiled-executable'

declare const __ORCA_BUN_AOT__: boolean | undefined

const WARMUP_KILL_TIMEOUT_MS = 10_000

const spawnWarmupPty: typeof pty.spawn = (file, args, options) => {
  if (process.platform !== 'win32' || (typeof __ORCA_BUN_AOT__ === 'boolean' && __ORCA_BUN_AOT__)) {
    throw new Error('node-pty warmup is unavailable on this runtime')
  }
  const requireFromMain = createRequire(__filename)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: node-pty's installed package implements the declared spawn contract.
  const nodePty = requireFromMain('node-pty') as typeof pty
  return nodePty.spawn(file, args, options)
}

/** Move first-ConPTY startup cost ahead of the user’s first terminal when possible. */
export function warmWindowsConptyOnce(spawnPty: typeof pty.spawn = spawnWarmupPty): void {
  if (process.platform !== 'win32') {
    return
  }
  // Defer warmup so the daemon’s ready/handshake path can proceed first.
  setImmediate(() => {
    void (async () => {
      try {
        // Establish the kill-on-close host job before spawning either orca-terminal-host.exe or node-pty.
        assignHostProcessToKillOnCloseJob()
        if (spawnPty === spawnWarmupPty && isRustPtyHostEnabled()) {
          if (await isDetachedRustPtyHostOwnedByAnotherDaemon()) {
            return
          }
          // Skip private fallback so startup warmup never races with cross-protocol live handover.
          const rustHost = await getSharedRustPtyHostClient({ skipPrivateFallback: true })
          if (!rustHost) {
            return
          }
          const shell = windowsComSpec()
          const proc = await rustHost.spawnPty(shell, ['/c', 'exit'], {
            name: 'xterm-256color',
            cols: 2,
            rows: 1,
            cwd: os.homedir(),
            env: process.env
          })
          const dataSub = proc.onData?.(() => {})
          let exitSub: pty.IDisposable | undefined
          const disposeSubs = (): void => {
            dataSub?.dispose()
            exitSub?.dispose()
          }
          const killTimer = setTimeout(() => {
            disposeSubs()
            try {
              proc.kill()
            } catch {}
          }, WARMUP_KILL_TIMEOUT_MS)
          killTimer.unref?.()
          exitSub = proc.onExit(() => {
            clearTimeout(killTimer)
            disposeSubs()
          })
          return
        }
        if (spawnPty === spawnWarmupPty && isBunStandaloneRuntime()) {
          return
        }
        const shell = windowsComSpec()
        // Warm the bundled ConPTY binaries used by real terminal spawns, falling back as they do.
        const proc = spawnWithSystemConptyFallback(
          (useConptyDll) =>
            spawnPty(shell, ['/c', 'exit'], {
              name: 'xterm-256color',
              cols: 2,
              rows: 1,
              cwd: os.homedir(),
              env: process.env as Record<string, string>,
              useConptyDll
            }),
          shell
        )
        const dataSub = proc.onData(() => {})
        let exitSub: pty.IDisposable | undefined
        const disposeSubs = (): void => {
          dataSub.dispose()
          exitSub?.dispose()
        }
        const killTimer = setTimeout(() => {
          disposeSubs()
          try {
            proc.kill()
          } catch {
            /* A stuck warmup shell must not make cleanup fail. */
          }
        }, WARMUP_KILL_TIMEOUT_MS)
        killTimer.unref?.()
        exitSub = proc.onExit(() => {
          clearTimeout(killTimer)
          disposeSubs()
        })
      } catch {
        /* Warmup is optional; real spawns report their own errors. */
      }
    })()
  })
}
