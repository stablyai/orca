import { once } from 'node:events'
import { spawnProcess } from '@orca/process-host'
import type { PipedProcessSpawner } from '@orca/process-host/process-spec'
import { buildWslExecArgs } from '../../../shared/shell/wsl/wsl-login-shell-command'
import {
  commandLineLength,
  MAX_COMMAND_LINE_CHARS
} from '../../../shared/shell/launch/windows-command-line-budget'
import type { OrcadHostTransport } from '../../managed-server/install/orcad-host-transport'
import type { RemoteCommandChannel } from '../../managed-server/install/remote-install-transport'
import {
  createSshOperationAbortError,
  type SshExecOptions
} from '../../ssh/connection/ssh-exec-options'
import { writeStringViaExecStdin } from '../../ssh/file-transfer/ssh-exec-stdin-file-transfer'
import { POSIX_STDIN_COMMAND_SCRIPT } from '../../ssh/remote-exec/ssh-posix-command-wrapper'
import { resolveWslInteropSpawnCwd } from '../execution/wsl-interop-spawn-directory'
import { wrapWslCommandProcess } from '../execution/wsl-command-channel'
import { WSL_COMMAND_LOOP_ARGV0, WSL_COMMAND_LOOP_SCRIPT } from '../execution/wsl-command-loop'
import {
  isWslRunningWitnessWanted,
  onWslRunningWitnessDemandEnded,
  registerWslRunningWitness
} from '../execution/wsl-running-witness'
import {
  createWslCommandLoopPool,
  type WslCommandLoopPoolOptions
} from '../execution/wsl-command-loop-pool'
import { uploadDirectoryIntoWsl, wslGuestSourcePath } from '../filesystem/wsl-directory-upload'
import { resolveWslExecutablePath } from '../execution/wsl-executable-path'
import {
  noteWslDistroLaunched,
  noteWslDistroMayHaveStopped,
  readWslDistroRunningState
} from '../discovery/wsl-background-distro-gate'
import { readWslDistroRegistryIdShared } from '../discovery/wsl-distro-registry-id'
import { ORCAD_WSL_DISTRO_GUID_ENV } from '../../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env'
import {
  ORCAD_IDLE_TIMEOUT_ENV,
  WSL_ORCAD_IDLE_EXIT_TIMEOUT_MS
} from '../../../shared/remote-runtime/orcad-lifecycle/orcad-idle-exit'
import type { WslOrcadHostTarget } from './wsl-orcad-host-target'
import { pinnedWslHostLinuxUser } from './wsl-orcad-host-user'
import { isBackgroundFenced } from './wsl-orcad-background-stop-fences'
import {
  isNoBootRefusal,
  WslDistroConfirmedStoppedError,
  WslDistroStoppedInSetUpError,
  WslDistroStoppedMeanwhileError
} from './connection/wsl-orcad-connection-errors'

export type WslOrcadHostTransport = OrcadHostTransport & {
  getTarget(): WslOrcadHostTarget
  /** Ends the idle command loops now instead of after their idle timeout. */
  dispose(): void
  /**
   * Runs `check` right before every wsl.exe this transport (or one derived from it) starts; a throw
   * refuses the spawn. Before that, the command that asks for the wsl.exe (its own, or a new loop's)
   * awaits `prove` with when it asked (performance.now()). Returns the unregister.
   */
  gateSpawns(check: () => void, prove?: (requestedAt: number) => Promise<void>): () => void
}

export type WslOrcadHostTransportOptions = {
  target: WslOrcadHostTarget
  /** Test seam; production spawns through process-host. */
  spawn?: PipedProcessSpawner
  /** Default tar beat /mnt copy on win-lowspec (0.97s vs 1.6s/20MB); guest-mount opts into direct reads when visible. */
  uploadSource?: 'tar' | 'guest-mount'
  /**
   * false runs every command on its own wsl.exe: for one-shot transports (liveness reads, account
   * facts, the uninstall stop) that would never reuse a loop, and for tests.
   */
  commandLoops?: boolean
  /** Test seam for the loop pool's self-test timing. */
  commandLoopTiming?: Pick<WslCommandLoopPoolOptions, 'readyTimeoutMs' | 'retryBackoffMs' | 'now'>
  /** Test seam; production shares the deploy's own registry read (no extra reg.exe). */
  readDistroRegistryId?: (distro: string) => Promise<string | null>
  /** Overrides the host's pinned account; null runs as the distro's default user. */
  user?: string | null
  /** For a Remove or a pairing repair: a stop isn't reported as one during a set-up. */
  outsideSetUp?: boolean
  /** Once aborted, no wsl.exe starts and running ones end, so a late step can't boot a stopped distro. */
  signal?: AbortSignal
}

const WSL_STDIN_COMMAND_ARGV0 = 'orca-wsl-stdin-exec'

/**
 * Whoever asked, a click or a background step: a second try starts nothing unless a list read since
 * then names the distro. No fence replaces this: some pass while they are open or a user connect runs.
 */
async function assertRunsForSecondTry(
  { target: { distro }, outsideSetUp }: WslOrcadHostTransportOptions,
  secondTryOf: Error,
  requestedAt: number
): Promise<void> {
  const state = await readWslDistroRunningState(distro, { startedAfter: requestedAt })
  if (state === 'stopped') {
    if (isBackgroundFenced(distro)) {
      throw new WslDistroConfirmedStoppedError(distro)
    }
    throw outsideSetUp
      ? new WslDistroStoppedMeanwhileError(distro)
      : new WslDistroStoppedInSetUpError(distro)
  }
  if (state === 'unverifiable') {
    throw secondTryOf
  }
}

/** Reuse loops for stdin-free probes; stdin consumers get dedicated wsl.exe children. WSL is a Linux host without SFTP, so transfers use exec. */
export function createWslOrcadHostTransport(
  options: WslOrcadHostTransportOptions
): WslOrcadHostTransport {
  const spawn = options.spawn ?? spawnProcess
  const { target } = options
  const wslCommandLine = (shellArgs: string[]): { program: string; args: string[] } => {
    const program = resolveWslExecutablePath()
    const args = buildWslExecArgs(target.distro, shellArgs, {
      user:
        options.user === null ? undefined : (options.user ?? pinnedWslHostLinuxUser(target.distro))
    })
    return { program, args }
  }
  const fitsCommandLine = (shellArgs: string[]): boolean => {
    const { program, args } = wslCommandLine(shellArgs)
    return commandLineLength([program, ...args]) <= MAX_COMMAND_LINE_CHARS
  }
  let disposed = false
  const spawnGates = new Set<() => void>()
  const spawnProofs = new Set<(requestedAt: number) => Promise<void>>()
  // Sequential, one anchor: a later proof reuses a probe an earlier one started after it.
  const proveSpawn = async (requestedAt: number): Promise<void> => {
    for (const prove of spawnProofs) {
      await prove(requestedAt)
    }
  }
  const spawnWsl = (shellArgs: string[]) => {
    // Checked at the spawn itself: a command can wait (e.g. on a loop self-test) after its caller's
    // own check, and a stop heard meanwhile must not let this wsl.exe boot the distro again.
    if (options.signal?.aborted) {
      throw createSshOperationAbortError()
    }
    for (const check of spawnGates) {
      check()
    }
    const { program, args } = wslCommandLine(shellArgs)
    if (commandLineLength([program, ...args]) > MAX_COMMAND_LINE_CHARS) {
      throw new Error('WSL command exceeds the Windows command-line limit')
    }
    const child = spawn({
      program,
      args,
      cwd: resolveWslInteropSpawnCwd(),
      // Request UTF-8 for wsl.exe's own errors; default is UTF-16LE.
      env: { ...process.env, WSL_UTF8: '1' }
    })
    // Any launch starts the distro, so an older "stopped" read no longer answers: a user act's
    // connect is never refused its own bridges by the read taken before it booted the distro.
    noteWslDistroLaunched(target.distro)
    return child
  }
  const loops =
    options.commandLoops === false
      ? null
      : createWslCommandLoopPool({
          ...options.commandLoopTiming,
          spawnLoop: (marker) =>
            spawnWsl(['sh', '-c', WSL_COMMAND_LOOP_SCRIPT, WSL_COMMAND_LOOP_ARGV0, marker]),
          // A gated (no-boot) transport's loop ending unasked, before its self-test answered or
          // while idle or busy after it, may be a terminate. Why note here: the stop's own note
          // (holder exit, bridge) can land after the fallback or replacement spawn, or never. An
          // ungated (user) transport notes nothing: its next wsl.exe may boot the distro anyway.
          // At most one note per loop: it proves nothing, so the fence makes the fallback prove the
          // distro runs first, and refuses it only if a running list omits it. A guest whose loop
          // always ends before answering (other than 97/98) has a wsl.exe that cannot start it, so
          // a direct one fails too.
          onUnrequestedLoopExit: () => {
            if (spawnGates.size > 0) {
              noteWslDistroMayHaveStopped(target.distro)
            }
          },
          spawnRefused: (error) =>
            isNoBootRefusal(error) || (error instanceof Error && error.name === 'AbortError'),
          proveSpawn: (requestedAt) => (spawnProofs.size > 0 ? proveSpawn(requestedAt) : null),
          keepWarm: () => isWslRunningWitnessWanted(target.distro)
        })
  // A live loop witnesses the distro runs while its unasked exit notes a stop: on a gated transport.
  const unregisterWitness = loops
    ? registerWslRunningWitness(target.distro, () => spawnGates.size > 0 && loops.hasWitnessLoop())
    : null
  const open = async (
    shellArgs: string[],
    execOptions?: SshExecOptions,
    stdinPayload?: string
  ): Promise<RemoteCommandChannel> => {
    if (execOptions?.signal?.aborted || options.signal?.aborted) {
      throw createSshOperationAbortError()
    }
    const requestedAt = performance.now()
    if (spawnProofs.size > 0) {
      await proveSpawn(requestedAt)
    }
    if (execOptions?.secondTryOf) {
      await assertRunsForSecondTry(options, execOptions.secondTryOf, requestedAt)
      if (execOptions.signal?.aborted || disposed) {
        throw createSshOperationAbortError()
      }
    }
    const child = spawnWsl(shellArgs)
    const channel = wrapWslCommandProcess(child)
    if (stdinPayload !== undefined) {
      // Straight to wsl.exe: a write error (EPIPE when it exits unread) stays with the channel's
      // ignored stdin errors, so its exit code and stderr report the failure. The channel's own
      // end() then sees stdin already ended and adds nothing.
      child.stdin.end(stdinPayload)
    }
    const endOnAbort = (): void => {
      channel.destroy(createSshOperationAbortError())
    }
    options.signal?.addEventListener('abort', endOnAbort, { once: true })
    channel.once('close', () => options.signal?.removeEventListener('abort', endOnAbort))
    // Reject spawn failure while opening the channel, matching SSH, rather than as a later stream error.
    const spawnError = (error: Error): void => {
      channel.destroy(error)
    }
    channel.on('error', spawnError)
    try {
      await once(child, 'spawn')
    } finally {
      channel.off('error', spawnError)
    }
    return channel
  }
  // A fence runs before every guest command of a derived transport; the loops stay shared.
  const build = (fence: string | null): WslOrcadHostTransport => {
    const fenced = (command: string): string => (fence ? `${fence} ${command}` : command)
    const guestSource = (localDir: string): string | null =>
      options.uploadSource === 'guest-mount' ? wslGuestSourcePath(localDir, target.distro) : null
    const transport: WslOrcadHostTransport = {
      // wrapCommand is SSH-only; WSL starts sh directly without a login shell.
      exec: (command, execOptions) => open(['sh', '-c', fenced(command)], execOptions),
      async execWithClosedStdin(command, execOptions) {
        const line = fenced(command)
        if (execOptions?.secondTryOf) {
          loops?.giveUp()
        }
        const looped = await loops?.run(line, execOptions?.signal)
        if (looped) {
          return looped
        }
        // Off the loop (cold-boot self-test timeout, all loops busy) a launch script can outgrow
        // argv; its stdin is unused, so it carries the script instead.
        return fitsCommandLine(['sh', '-c', line])
          ? open(['sh', '-c', line], execOptions)
          : open(
              [
                'sh',
                '-c',
                POSIX_STDIN_COMMAND_SCRIPT,
                WSL_STDIN_COMMAND_ARGV0,
                String(Buffer.byteLength(line))
              ],
              execOptions,
              line
            )
      },
      // The base transport owns the loops; a fenced one shares them.
      dispose: () => {
        if (!fence) {
          disposed = true
          // A held background fence keeps one loop as its dials' witness until the last fence ends.
          if (loops?.dispose()) {
            onWslRunningWitnessDemandEnded(target.distro, () => {
              loops.releaseWarm()
              unregisterWitness?.()
            })
          } else {
            unregisterWitness?.()
          }
        }
      },
      withCommandFence: (next) => build(next),
      gateSpawns: (check, prove) => {
        spawnGates.add(check)
        if (prove) {
          spawnProofs.add(prove)
        }
        return () => {
          spawnGates.delete(check)
          if (prove) {
            spawnProofs.delete(prove)
          }
        }
      },
      // Without systemd, nohup children die with wsl.exe; launch orcad in a new session.
      orcadLaunchDetach: 'setsid',
      // Bind launches to the registration the guest cannot read itself.
      // An idle orcad alone keeps the distro running, so it exits sooner here than on SSH.
      orcadLaunchEnv: async () => {
        const id = await (options.readDistroRegistryId ?? readWslDistroRegistryIdShared)(
          target.distro
        )
        return [
          ...(id ? [[ORCAD_WSL_DISTRO_GUID_ENV, id] as const] : []),
          [ORCAD_IDLE_TIMEOUT_ENV, String(WSL_ORCAD_IDLE_EXIT_TIMEOUT_MS)]
        ]
      },
      usesSystemSshTransport: () => false,
      // One transport, one wsl.exe lane: nothing underneath is ever replaced.
      getConnectGeneration: () => 0,
      getTarget: () => target,
      writeFile: (remotePath, contents, fileOptions) =>
        writeStringViaExecStdin(transport, remotePath, contents, { signal: fileOptions?.signal }),
      uploadPrivatePayload: (source, destination, signal) =>
        uploadDirectoryIntoWsl(transport, source, guestSource(source), destination, {
          signal,
          privatePayload: true
        }),
      uploadDirectory: (localDir, remoteDir, fileOptions) =>
        uploadDirectoryIntoWsl(transport, localDir, guestSource(localDir), remoteDir, {
          signal: fileOptions?.signal
        })
    }
    return transport
  }
  return build(null)
}
