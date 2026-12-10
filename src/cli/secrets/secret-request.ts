// Prints only the outcome: the value reaches only a private file or the command after `--`.
import { readFile, rm } from 'node:fs/promises'
import { constants } from 'node:os'
import { spawnProcess } from '@orca/process-host'
import { readInjectedAgentSessionId } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import {
  SECRET_REQUEST_SCOPES,
  type SecretRequestCreateResult,
  type SecretRequestScope,
  type SecretRequestWaitResult
} from '../../shared/secret-requests/secret-request-contract'
import type { CommandHandler } from '../dispatch/dispatch'
import {
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'
import { prepareMcpCommandLaunch } from '../mcp/mcp-command-launch'
import { refuseForwardedShell } from '../slack/slack-action-files'
import { createSecretOutputRedactor } from './secret-output-redaction'

// Short waits, so a lost connection shows up and a signal withdraws the card promptly.
const WAIT_SLICE_MS = 60_000
const WAIT_GRACE_MS = 10_000
const DEFAULT_TIMEOUT_SECONDS = 30 * 60

function scopeFlag(flags: Map<string, string | boolean>): SecretRequestScope {
  const scope = getOptionalStringFlag(flags, 'scope') ?? 'project'
  const known = SECRET_REQUEST_SCOPES.find((entry) => entry === scope)
  if (!known) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--scope takes ${SECRET_REQUEST_SCOPES.join(', ')}.`
    )
  }
  return known
}

/** What follows the first standalone `--`: the command that gets the secret in its environment. */
function commandAfterDashes(rawArgs: readonly string[] | undefined): string[] {
  const at = rawArgs?.indexOf('--') ?? -1
  return at === -1 || !rawArgs ? [] : rawArgs.slice(at + 1)
}

type PreparedLaunch = ReturnType<typeof prepareMcpCommandLaunch>

/** Resolved before anyone types, so a mistyped command never costs the owner's answer. */
function prepareLaunch(name: string, command: string[], cwd: string): PreparedLaunch {
  const [program, ...args] = command
  try {
    return prepareMcpCommandLaunch({ command: program, args, env: { [name]: '' } }, cwd)
  } catch (error) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Couldn't start ${program}: ${error instanceof Error ? error.message : String(error)}`
    )
  }
}

async function runWithSecret(
  name: string,
  value: string,
  launch: PreparedLaunch,
  cwd: string
): Promise<number> {
  // Launch messages can quote the environment, so only an errno code reaches the output.
  const couldntStart = (error: unknown): number => {
    const code = error instanceof Error && 'code' in error ? error.code : undefined
    const why = typeof code === 'string' && /^E[A-Z0-9]+$/.test(code) ? ` (${code})` : ''
    process.stderr.write(`orca secret request: couldn't start ${launch.program}${why}.\n`)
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
      env: { ...launch.env, [name]: value },
      stdio: ['inherit', 'pipe', 'pipe']
    })
  } catch (error) {
    return couldntStart(error)
  }
  const pipes = [
    [child.stdout, process.stdout],
    [child.stderr, process.stderr]
  ] as const
  const drained = pipes.map(
    ([from, to]) =>
      new Promise<void>((resolve) => {
        if (!from) {
          resolve()
          return
        }
        const redactor = createSecretOutputRedactor(name, value)
        from.on('data', (chunk: Buffer) => to.write(redactor.write(chunk)))
        from.on('close', () => {
          to.write(redactor.end())
          resolve()
        })
      })
  )
  // Ctrl+C already reaches the child through the terminal's process group.
  const onSigterm = (): void => {
    child.kill('SIGTERM')
  }
  process.on('SIGTERM', onSigterm)
  try {
    const code = await new Promise<number>((resolve) => {
      child.once('error', (error) => resolve(couldntStart(error)))
      child.once('exit', (exitCode, signal) =>
        resolve(exitCode ?? (signal ? 128 + (constants.signals[signal] ?? 0) : 1))
      )
    })
    await Promise.all(drained)
    return code
  } finally {
    process.off('SIGTERM', onSigterm)
  }
}

const ENDING_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const

export const SECRET_HANDLERS: Record<string, CommandHandler> = {
  'secret request': async ({ flags, client, cwd, json, rawArgs }) => {
    const name = getRequiredStringFlag(flags, 'name')
    const why = getRequiredStringFlag(flags, 'why')
    const scope = scopeFlag(flags)
    const command = commandAfterDashes(rawArgs)
    if (command.length > 0) {
      refuseForwardedShell(
        "This shell forwards orca to another machine, so the command after -- can't run where you are. Run it from a shell on the machine that runs Orca."
      )
    }
    const launch = command.length > 0 ? prepareLaunch(name, command, cwd) : null
    const timeoutMs =
      (getOptionalPositiveIntegerFlag(flags, 'timeout') ?? DEFAULT_TIMEOUT_SECONDS) * 1000
    const sessionId = readInjectedAgentSessionId()
    const projectId = getOptionalStringFlag(flags, 'project')
    const created = await client.call<SecretRequestCreateResult>('secretRequests.create', {
      name,
      why,
      scope,
      timeoutMs,
      ...(projectId ? { projectId } : {}),
      ...(process.env.ORCA_WORKTREE_ID ? { worktreeId: process.env.ORCA_WORKTREE_ID } : {}),
      ...(sessionId ? { callerSessionId: sessionId } : {})
    })
    const { requestId, claim } = created.result
    if (!json) {
      process.stderr.write(`Waiting for ${name} on a secret request card in Orca…\n`)
    }
    const withdraw = (): Promise<unknown> =>
      client.call('secretRequests.cancel', { requestId, claim }).catch(() => undefined)
    const onSignal = (signal: NodeJS.Signals) => (): void => {
      void withdraw().finally(() => process.exit(128 + (constants.signals[signal] ?? 0)))
    }
    const handlers = ENDING_SIGNALS.map((signal) => [signal, onSignal(signal)] as const)
    handlers.forEach(([signal, handler]) => process.once(signal, handler))
    // The host ends the request; this bound only stops a host that went quiet.
    const giveUpAt = Date.now() + timeoutMs + WAIT_SLICE_MS
    let outcome: SecretRequestWaitResult = { state: 'pending' }
    try {
      while (outcome.state === 'pending' && Date.now() < giveUpAt) {
        outcome = (
          await client.call<SecretRequestWaitResult>(
            'secretRequests.wait',
            { requestId, claim, timeoutMs: WAIT_SLICE_MS },
            { timeoutMs: WAIT_SLICE_MS + WAIT_GRACE_MS }
          )
        ).result
      }
    } finally {
      handlers.forEach(([signal, handler]) => process.off(signal, handler))
      if (outcome.state === 'pending') {
        await withdraw()
      }
    }
    if (outcome.state !== 'provided') {
      const said = outcome.state === 'pending' ? 'expired' : outcome.state
      if (json) {
        console.log(JSON.stringify({ name, state: said }))
      } else {
        console.log(`${name} ${said}`)
      }
      process.exitCode = 1
      return
    }
    if (!launch) {
      if (json) {
        console.log(JSON.stringify({ name, state: 'provided', file: outcome.file }))
      } else {
        console.log(`${name} provided`)
        console.log(`file: ${outcome.file}`)
      }
      return
    }
    let value: string
    try {
      value = await readFile(outcome.file, 'utf8')
    } catch {
      throw new RuntimeClientError(
        'invalid_argument',
        "The secret was saved on the Orca host this command reached, which isn't this computer. Run it in a terminal on that host."
      )
    }
    await rm(outcome.file, { force: true })
    if (json) {
      console.log(JSON.stringify({ name, state: 'provided' }))
    } else {
      process.stderr.write(`${name} provided\n`)
    }
    process.exitCode = await runWithSecret(name, value, launch, cwd)
  }
}
