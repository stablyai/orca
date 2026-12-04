import { spawn } from 'node:child_process'
import { Duplex, Readable } from 'node:stream'
import { finished } from 'node:stream/promises'
import { getSystemErrorName } from 'node:util'
import { createOutputSink } from '@orca/process-host/bounded-output-sink'
import { dropInheritedNiceBoost } from '@orca/process-host/native-process-spawn'
import { endSubprocessStdin } from '../../../../shared/process-streams/subprocess-stdin-write'
import { readBootstrapStatus } from '../../../provider-process/provider-bootstrap-status'
import { readProviderLeaderOutcome } from '../../../provider-process/provider-leader-outcome'
import type { HostedCommandEvent, HostedCommandRequest } from './hosted-command-protocol'

type CommandResult = Extract<HostedCommandEvent, { type: 'result' }>

export function executeHostedCommand(
  ownerPath: string,
  request: HostedCommandRequest,
  send: (event: HostedCommandEvent) => void
): () => void {
  const { id, command, args, cwd, env, encoding, maxBuffer, stdin, timeout } = request
  const stdout = createOutputSink(maxBuffer)
  const stderr = createOutputSink(maxBuffer)
  const decode = (buffer: Buffer): string | Uint8Array =>
    encoding === 'buffer' ? buffer : buffer.toString(encoding)
  let settled = false
  let completed: CommandResult | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const settle = (
    failure?: Pick<CommandResult, 'error' | 'stopped'>,
    waitForClose = false
  ): void => {
    if (!settled) {
      settled = true
      clearTimeout(timer)
      const result: CommandResult = {
        type: 'result',
        id,
        output: { stdout: decode(stdout.buffer()), stderr: decode(stderr.buffer()) },
        ...failure
      }
      if (waitForClose) {
        completed = result
      } else {
        send(result)
      }
    }
  }
  let child: ReturnType<typeof spawn>
  try {
    child = spawn(
      ownerPath,
      [
        '--cli-input-fd7',
        '0',
        '2000',
        'read-command',
        'stdin-end-and-sigterm',
        '--',
        command,
        ...args
      ],
      { cwd, env, stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe', 'pipe', 'pipe', 'pipe'] }
    )
    dropInheritedNiceBoost(child.pid)
  } catch (error) {
    settle({ error: describeSpawnError(command, error) })
    send({ type: 'terminated', id })
    return () => {}
  }

  const [output, errors, owner, gate, status, outcome, input] = child.stdio.slice(1)
  const stop = (failure: Pick<CommandResult, 'error' | 'stopped'>): void => {
    if (settled) {
      return
    }
    // Closing either pipe also works when the process dies before any PID can make it back.
    gate?.destroy()
    owner?.destroy()
    input?.destroy()
    output?.destroy()
    errors?.destroy()
    settle(failure)
  }
  child.on('error', (error) => stop({ error: describeSpawnError(command, error) }))
  child.once('close', () => {
    if (completed) {
      send({ ...completed, terminated: true })
      return
    }
    if (!settled) {
      stop({ error: { message: `${command} command owner closed before reporting an outcome` } })
    }
    send({ type: 'terminated', id })
  })
  if (
    !(output instanceof Readable) ||
    !(errors instanceof Readable) ||
    !(status instanceof Readable) ||
    !(outcome instanceof Readable) ||
    !(owner instanceof Duplex) ||
    !(gate instanceof Duplex) ||
    !(input instanceof Duplex)
  ) {
    stop({ error: { message: `${command} command owner did not open its pipes` } })
    return () => {}
  }
  for (const pipe of [owner, gate, input]) {
    pipe.on('error', () => {})
  }
  owner.resume()
  const collect = (stream: Readable, sink: typeof stdout): void => {
    stream.on('data', (chunk: Buffer) => {
      if (!settled) {
        sink.write(chunk)
        if (sink.truncated()) {
          stop({
            error: {
              message: `${command} output exceeded maxBuffer`,
              code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
              killed: true
            }
          })
        }
      }
    })
  }
  collect(output, stdout)
  collect(errors, stderr)
  const bootstrap = readBootstrapStatus(status)
  const launched = bootstrap.initial.then(async () => {
    if (settled) {
      return
    }
    bootstrap.checkGated()
    gate.end('g\n')
    endSubprocessStdin(input, stdin ?? '')
    const errno = await bootstrap.ended
    if (errno !== null) {
      const code = getSystemErrorName(-errno)
      throw Object.assign(new Error(`spawn ${command} ${code}`), { errno: -errno, code })
    }
  })
  timer = setTimeout(() => stop({ stopped: 'timeout' }), timeout)
  void Promise.all([
    readProviderLeaderOutcome(outcome),
    launched,
    finished(output, { cleanup: true }),
    finished(errors, { cleanup: true })
  ]).then(
    ([exit]) => {
      if (settled) {
        return
      }
      if (!exit) {
        stop({ error: { message: `${command} command owner lost its exit status` } })
        return
      }
      owner.end('release\n')
      if (exit.code === 0) {
        settle(undefined, true)
        return
      }
      const cmd = [command, ...args].join(' ')
      const text = stderr.text()
      const message =
        process.platform === 'darwin'
          ? text.trim() || `${command} exited with ${exit.code}`
          : `Command failed: ${cmd}\n${text}`
      settle(
        {
          error: {
            ...exit,
            message,
            killed: exit.signal !== null,
            ...(process.platform === 'darwin' ? {} : { cmd })
          }
        },
        true
      )
    },
    (error: unknown) => stop({ error: describeSpawnError(command, error) })
  )
  return () => stop({ stopped: 'abort' })
}

function describeSpawnError(command: string, cause: unknown): NonNullable<CommandResult['error']> {
  const error: NodeJS.ErrnoException = cause instanceof Error ? cause : new Error(String(cause))
  const syscall = `spawn ${command}`
  return error.code
    ? {
        code: error.code,
        errno: error.errno,
        path: command,
        syscall,
        message: `${syscall} ${error.code}`
      }
    : { message: error.message }
}
