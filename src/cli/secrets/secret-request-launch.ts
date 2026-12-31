import { accessSync, constants as fsConstants, statSync } from 'node:fs'
import { constants } from 'node:os'
import { spawnProcess } from '@orca/process-host'
import { overlayEnvironmentVariables } from '#shared/shell/launch/environment-overlay'
import { RuntimeClientError } from '../runtime/connection/types'
import { prepareMcpCommandLaunch } from '../mcp/mcp-command-launch'
import { createSecretOutputRedactor } from './secret-output-redaction'
import { errorMessage } from '#shared/errors/error-message'

// A background process can keep the command's pipes open after it exits; trailing output gets this long.
const OUTPUT_DRAIN_GRACE_MS = 250

export type PreparedLaunch = ReturnType<typeof prepareMcpCommandLaunch>

// Program lookup and Windows shims read these, so a value under one of them would change what runs.
const LAUNCHER_ENV_NAMES = new Set(['PATH', 'PATHEXT', 'NODE_PATH', 'COMSPEC', 'SYSTEMROOT'])

/** Resolved before anyone types, so a mistyped command never costs the owner's answer. */
export function prepareLaunch(name: string, command: string[], cwd: string): PreparedLaunch {
  const [program, ...args] = command
  const refuse = (why: string): RuntimeClientError =>
    new RuntimeClientError('invalid_argument', `Couldn't start ${program}: ${why}`)
  if (LAUNCHER_ENV_NAMES.has(name.toUpperCase())) {
    throw refuse(
      `${name} also decides which program runs, so it can't carry a secret. Use another name.`
    )
  }
  let launch: PreparedLaunch
  try {
    // An agent's nested `orca` keeps its session's profile, as `orca mcp connect` does.
    launch = prepareMcpCommandLaunch({ command: program, args, env: { [name]: '' } }, cwd, {
      preserveUserDataPath: true
    })
  } catch (error) {
    throw refuse(errorMessage(error))
  }
  // A path is returned as written, so check it here too: PATH lookups already found a program.
  if (!isLaunchableFile(launch.program)) {
    throw refuse('no program there.')
  }
  return launch
}

function isLaunchableFile(path: string): boolean {
  try {
    accessSync(path, fsConstants.X_OK)
    return statSync(path).isFile()
  } catch {
    return false
  }
}

// Error messages can quote the environment, so only an errno code reaches the output.
function errnoSuffix(error: unknown): string {
  const code = error instanceof Error && 'code' in error ? error.code : undefined
  return typeof code === 'string' && /^E[A-Z0-9]+$/.test(code) ? ` (${code})` : ''
}

function isBrokenPipe(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'EPIPE'
}

export async function runWithSecret(
  name: string,
  value: string,
  launch: PreparedLaunch,
  cwd: string
): Promise<number> {
  const couldntStart = (error: unknown): number => {
    process.stderr.write(
      `orca secret request: couldn't start ${launch.program}${errnoSuffix(error)}.\n`
    )
    return 1
  }
  if (value.includes('\0')) {
    process.stderr.write(
      `orca secret request: ${name} holds a NUL character, which no environment variable can.\n`
    )
    return 1
  }
  let child: ReturnType<typeof spawnProcess>
  try {
    child = spawnProcess({
      program: launch.program,
      args: launch.args,
      cwd,
      // Windows keeps one case alias, so the answer must replace the uppercased placeholder.
      env: overlayEnvironmentVariables(launch.env, { [name]: value }, process.platform),
      stdio: ['inherit', 'pipe', 'pipe']
    })
  } catch (error) {
    return couldntStart(error)
  }
  const pipes = [
    [child.stdout, process.stdout],
    [child.stderr, process.stderr]
  ] as const
  // Pipes paused on a slow reader; the post-exit grace counts only while none is, so it never cuts output short.
  const paused = new Set<NodeJS.ReadableStream>()
  let onFlowing: (() => void) | undefined
  const unpause = (from: NodeJS.ReadableStream): void => {
    if (paused.delete(from) && paused.size === 0) {
      onFlowing?.()
    }
  }
  let terminating = false
  // Only a reader that quit (EPIPE) may end the copy quietly; a full disk must not pass for success.
  let outputFailure: unknown
  const drains = pipes.map(([from, to]) => {
    const redactor = createSecretOutputRedactor(name, value)
    let finished = !from
    const finish = (): void => {
      if (!finished) {
        finished = true
        from?.destroy()
        to.write(redactor.end())
      }
    }
    const closed = new Promise<void>((resolve) => {
      if (!from) {
        resolve()
        return
      }
      // A reader that quit (`| head`) fails our write: stop copying. Kept after return; buffered writes fail late.
      to.on('error', (error) => {
        if (!isBrokenPipe(error)) {
          outputFailure ??= error
        }
        finished = true
        from.destroy()
        // A failed write never drains, so it must not hold the grace open.
        unpause(from)
      })
      from.on('data', (chunk: Buffer) => {
        // Pause on a slow reader so output waits in the child, not in Orca's memory.
        if (!finished && !to.write(redactor.write(chunk))) {
          from.pause()
          paused.add(from)
          to.once('drain', () => {
            from.resume()
            unpause(from)
          })
        }
      })
      from.on('close', () => {
        finish()
        resolve()
      })
    })
    return { closed, finish }
  })
  let exited = false
  // Ctrl+C already reaches the child through the terminal's process group; Orca waits for its exit.
  const onSigint = (): void => {}
  // Once the command is gone only its output is left, so SIGTERM stops waiting on a stuck reader.
  const onSigterm = (): void => {
    if (exited) {
      process.exit(128 + constants.signals.SIGTERM)
    }
    terminating = true
    child.kill('SIGTERM')
  }
  process.on('SIGINT', onSigint)
  process.on('SIGTERM', onSigterm)
  try {
    const code = await new Promise<number>((resolve) => {
      child.once('error', (error) => resolve(couldntStart(error)))
      child.once('exit', (exitCode, signal) =>
        resolve(exitCode ?? (signal ? 128 + (constants.signals[signal] ?? 0) : 1))
      )
    })
    exited = true
    let graceTimer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      Promise.all(drains.map(({ closed }) => closed)),
      new Promise<void>((resolve) => {
        const arm = (): void => {
          onFlowing = undefined
          graceTimer = setTimeout(() => {
            if (paused.size === 0 || terminating) {
              resolve()
            } else {
              onFlowing = arm
            }
          }, OUTPUT_DRAIN_GRACE_MS)
        }
        arm()
      })
    ])
    clearTimeout(graceTimer)
    onFlowing = undefined
    drains.forEach(({ finish }) => finish())
    const result = outputFailure !== undefined && code === 0 ? 1 : code
    if (outputFailure !== undefined) {
      process.stderr.write(
        `orca secret request: couldn't write the command's output${errnoSuffix(outputFailure)}.\n`
      )
    }
    if (terminating) {
      // A write still pending on a stuck reader would keep Orca alive.
      process.exit(result)
    }
    return result
  } finally {
    process.off('SIGINT', onSigint)
    process.off('SIGTERM', onSigterm)
  }
}
