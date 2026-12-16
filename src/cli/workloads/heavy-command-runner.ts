import { setTimeout as delay } from 'node:timers/promises'
import { constants } from 'node:os'
import { spawnProcess } from '@orca/process-host'
import {
  classifyHeavyCommand,
  heavyCommandBasename
} from '../../shared/host-workloads/heavy-command-classification'
import { heavyCommandChildLimits } from '../../shared/host-workloads/heavy-command-child-limits'
import type { HeavyCommandLease } from '../../main/host-workloads/heavy-command-queue'
import { HeavyCommandWorkerClient } from '../../main/host-workloads/heavy-command-worker-client'
import { prepareMcpCommandLaunch } from '../mcp/mcp-command-launch'

function inheritedLease(): HeavyCommandLease | null {
  const id = process.env.ORCA_HEAVY_COMMAND_ID
  const token = process.env.ORCA_HEAVY_COMMAND_TOKEN
  return id && token ? { id, token } : null
}

export async function runHeavyCommand(
  argv: string[],
  cwd: string,
  force: boolean
): Promise<number> {
  const words = argv[0] === '--' ? argv.slice(1) : argv
  const program = words[0]
  if (!program) {
    throw new Error('Usage: orca work run -- <command> [arguments]')
  }
  const args = words.slice(1)
  const kind = classifyHeavyCommand(program, args) ?? (force ? 'build' : null)
  const launch = prepareMcpCommandLaunch(
    {
      command: program,
      args,
      env: process.env.ORCA_USER_DATA_PATH
        ? { ORCA_USER_DATA_PATH: process.env.ORCA_USER_DATA_PATH }
        : {}
    },
    cwd,
    {
      preserveUserDataPath: true
    }
  )
  const shimDirectory = process.env.ORCA_HEAVY_COMMAND_BIN
  if (shimDirectory) {
    const key = Object.keys(launch.env).find((name) => name.toUpperCase() === 'PATH') ?? 'PATH'
    const separator = process.platform === 'win32' ? ';' : ':'
    launch.env[key] = [
      shimDirectory,
      ...(launch.env[key] ?? '')
        .split(separator)
        .filter((entry) => entry && entry !== shimDirectory)
    ].join(separator)
  }
  const cancellation = new AbortController()
  let child: ReturnType<typeof spawnProcess> | null = null
  const interrupt = (): void => {
    cancellation.abort()
    child?.kill('SIGINT')
  }
  const terminate = (): void => {
    cancellation.abort()
    child?.kill('SIGTERM')
  }
  process.on('SIGINT', interrupt)
  process.on('SIGTERM', terminate)
  let queue: HeavyCommandWorkerClient | null = null
  let lease: HeavyCommandLease | null = null
  try {
    if (kind !== null) {
      queue = new HeavyCommandWorkerClient(false)
      await queue.waitUntilReady(cancellation.signal, () =>
        process.stderr.write('[Orca queue] Waiting for the host to initialize its command queue.\n')
      )
      const inherited = inheritedLease()
      if (!inherited || !(await queue.inheritedLease(inherited))) {
        lease = await queue.enqueue({
          kind,
          label: `${heavyCommandBasename(program)} · ${kind}`,
          cwd,
          agentSessionId: process.env.ORCA_AGENT_SESSION_ID,
          terminalHandle: process.env.ORCA_TERMINAL_HANDLE
        })
        let last = ''
        let lastPrinted = 0
        for (;;) {
          cancellation.signal.throwIfAborted()
          const state = await queue.admit(lease)
          if (state.admitted) {
            break
          }
          const reason = state.status.waitReason
          const waiting =
            reason === 'unavailable'
              ? 'waiting for a fresh host resource check; retrying automatically'
              : `waiting for ${reason ?? 'an earlier command'}`
          const description = `position ${state.job.position}, ${waiting}`
          if (description !== last || Date.now() - lastPrinted > 30_000) {
            process.stderr.write(
              `[Orca queue] ${description}. Cancel with Ctrl+C; host settings can run this command outside the queue.\n`
            )
            last = description
            lastPrinted = Date.now()
          }
          await delay(500, undefined, { signal: cancellation.signal })
        }
        const limited = heavyCommandChildLimits(
          program,
          args,
          launch.env,
          (await queue.status()).policy
        )
        launch.args = limited.args
        launch.env = {
          ...limited.env,
          ORCA_HEAVY_COMMAND_ID: lease.id,
          ORCA_HEAVY_COMMAND_TOKEN: lease.token
        }
        process.stderr.write('[Orca queue] Starting command.\n')
      } else {
        // Nested runners share the outer reservation, but still get their own worker defaults.
        const limited = heavyCommandChildLimits(
          program,
          args,
          launch.env,
          (await queue.status()).policy
        )
        launch.args = limited.args
        launch.env = limited.env
      }
    }
    cancellation.signal.throwIfAborted()
    child = spawnProcess({
      program: launch.program,
      args: launch.args,
      cwd,
      env: launch.env,
      stdio: 'inherit'
    })
    const completion = new Promise<number>((resolve, reject) => {
      child?.once('error', reject)
      child?.once('exit', (code, signal) =>
        resolve(code ?? (signal ? 128 + (constants.signals[signal] ?? 1) : 1))
      )
    })
    void completion.catch(() => undefined)
    if (lease && queue && child.pid) {
      // A bookkeeping error must not release the slot while the child is still running.
      await queue.started(lease, child.pid).catch((error: unknown) => {
        process.stderr.write(`[Orca queue] Could not confirm the process: ${String(error)}\n`)
      })
    }
    return await completion
  } catch (error) {
    if (cancellation.signal.aborted) {
      return 130
    }
    throw error
  } finally {
    try {
      if (lease && queue) {
        await queue.release(lease)
      }
    } catch (error) {
      process.stderr.write(`[Orca queue] Could not release the reservation: ${String(error)}\n`)
    } finally {
      try {
        await queue?.close()
      } catch (error) {
        process.stderr.write(`[Orca queue] Could not close the worker: ${String(error)}\n`)
      } finally {
        process.off('SIGINT', interrupt)
        process.off('SIGTERM', terminate)
      }
    }
  }
}

export async function runHeavyCommandCli(
  argv: string[],
  cwd: string,
  force: boolean
): Promise<void> {
  try {
    process.exitCode = await runHeavyCommand(argv, cwd, force)
  } catch (error) {
    process.stderr.write(
      `Orca command queue: ${error instanceof Error ? error.message : String(error)}\n`
    )
    process.exitCode = 1
  }
}
