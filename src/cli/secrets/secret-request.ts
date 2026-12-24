// Prints only the outcome: the value reaches only a private file or the command after `--`.
import { readFile, rm } from 'node:fs/promises'
import { constants } from 'node:os'
import { readInjectedAgentSessionId } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import {
  SECRET_REQUEST_SCOPES,
  type SecretRequestCreateResult,
  type SecretRequestScope,
  type SecretRequestWaitResult
} from '../../shared/secret-requests/secret-request-contract'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import {
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'
import { getWslCallerDistro, toWslCallerPath } from '../hosts/wsl-caller-distro'
import { refuseForwardedShell } from '../slack/slack-action-files'
import { prepareLaunch, runWithSecret } from './secret-request-launch'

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

const ENDING_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const

/** Opens the card and waits for how it ends; a signal or a quiet host withdraws it. */
async function answerOnCard(
  client: HandlerContext['client'],
  json: boolean,
  request: {
    name: string
    why: string
    scope: SecretRequestScope | 'verify' | 'set'
    timeoutMs: number
    projectId?: string
  }
): Promise<SecretRequestWaitResult> {
  const { name, timeoutMs } = request
  const sessionId = readInjectedAgentSessionId()
  let ids: Pick<SecretRequestCreateResult, 'requestId' | 'claim'> | null = null
  let signalledDuringCreate: NodeJS.Signals | null = null
  const withdraw = (): Promise<unknown> =>
    ids
      ? client.call('secretRequests.cancel', { ...ids }).catch(() => undefined)
      : Promise.resolve()
  const withdrawAndExit = async (signal: NodeJS.Signals): Promise<never> => {
    await withdraw()
    process.exit(128 + (constants.signals[signal] ?? 0))
  }
  // Installed before creating, so a signal while the card is being opened still withdraws it.
  const onSignal = (signal: NodeJS.Signals) => (): void => {
    if (ids) {
      void withdrawAndExit(signal)
    } else {
      signalledDuringCreate = signal
    }
  }
  const handlers = ENDING_SIGNALS.map((signal) => [signal, onSignal(signal)] as const)
  handlers.forEach(([signal, handler]) => process.once(signal, handler))
  let outcome: SecretRequestWaitResult = { state: 'pending' }
  try {
    const created = await client.call<SecretRequestCreateResult>('secretRequests.create', {
      ...request,
      ...(process.env.ORCA_WORKTREE_ID ? { worktreeId: process.env.ORCA_WORKTREE_ID } : {}),
      ...(sessionId ? { callerSessionId: sessionId } : {})
    })
    const { requestId, claim } = created.result
    ids = { requestId, claim }
    if (signalledDuringCreate) {
      await withdrawAndExit(signalledDuringCreate)
    }
    if (!json) {
      process.stderr.write(`Waiting for ${name} on a secret request card in Orca…\n`)
    }
    // The host ends the request; this bound only stops a host that went quiet.
    const giveUpAt = Date.now() + timeoutMs + WAIT_SLICE_MS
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
    if (ids && outcome.state === 'pending') {
      await withdraw()
    }
  }
  return outcome
}

export const SECRET_HANDLERS: Record<string, CommandHandler> = {
  'secret request': async ({ flags, client, cwd, json, rawArgs }) => {
    // Trimmed as the host trims it, so the command gets the variable the card asks for.
    const name = getRequiredStringFlag(flags, 'name').trim()
    const why = getRequiredStringFlag(flags, 'why')
    const verify = flags.get('verify') === true
    const scope = scopeFlag(flags)
    const command = commandAfterDashes(rawArgs)
    if (verify && (flags.has('scope') || flags.has('project') || command.length > 0)) {
      throw new RuntimeClientError(
        'invalid_argument',
        '--verify saves and hands over nothing, so it takes no --scope, --project or command after --.'
      )
    }
    if (command.length > 0 && client.isRemote) {
      throw new RuntimeClientError(
        'invalid_environment',
        "The command after -- runs here, but this reaches another machine's Orca, which saves the answer there. Run it in a terminal on that machine, or drop the command to only save the answer there."
      )
    }
    if (command.length > 0 && getWslCallerDistro()) {
      // This Windows CLI would resolve and run a Windows program, not the one the WSL shell names.
      throw new RuntimeClientError(
        'invalid_environment',
        "The command after -- would run as a Windows program, not in your WSL shell. Drop the command to get the answer's file, or run it from a Windows terminal."
      )
    }
    if (command.length > 0) {
      refuseForwardedShell(
        "This shell forwards orca to another machine, so the command after -- can't run where you are. Run it from a shell on the machine that runs Orca."
      )
    }
    const launch = command.length > 0 ? prepareLaunch(name, command, cwd) : null
    const timeoutMs =
      (getOptionalPositiveIntegerFlag(flags, 'timeout') ?? DEFAULT_TIMEOUT_SECONDS) * 1000
    const projectId = getOptionalStringFlag(flags, 'project')
    const outcome = await answerOnCard(client, json, {
      name,
      why,
      scope: verify ? 'verify' : scope,
      timeoutMs,
      ...(projectId ? { projectId } : {})
    })
    if (outcome.state === 'matched' || outcome.state === 'mismatched') {
      if (json) {
        console.log(JSON.stringify({ name, state: outcome.state, tries: outcome.tries }))
      } else {
        console.log(`${name} ${outcome.state} (tries: ${outcome.tries})`)
      }
      process.exitCode = outcome.state === 'matched' ? 0 : 1
      return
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
      // As a WSL caller opens it, like Slack's file hand-off; a remote host's path names its own disk.
      const file = client.isRemote ? outcome.file : toWslCallerPath(outcome.file)
      if (json) {
        console.log(JSON.stringify({ name, state: 'provided', file }))
      } else {
        console.log(`${name} provided`)
        console.log(`file: ${file}`)
      }
      return
    }
    let value: string
    try {
      value = await readFile(outcome.file, 'utf8')
    } catch {
      throw new RuntimeClientError(
        'invalid_argument',
        "Couldn't read the secret's file: it expired after 10 minutes, or the Orca host this command reached isn't this computer. Ask again, from a terminal on the computer that runs Orca."
      )
    }
    await rm(outcome.file, { force: true })
    if (json) {
      console.log(JSON.stringify({ name, state: 'provided' }))
    } else {
      process.stderr.write(`${name} provided\n`)
    }
    process.exitCode = await runWithSecret(name, value, launch, cwd)
  },
  'secret set': async ({ flags, client, json }) => {
    const name = getRequiredStringFlag(flags, 'name').trim()
    const why =
      getOptionalStringFlag(flags, 'why') ?? `Set ${name} for agents to check your answers against.`
    const timeoutMs =
      (getOptionalPositiveIntegerFlag(flags, 'timeout') ?? DEFAULT_TIMEOUT_SECONDS) * 1000
    const outcome = await answerOnCard(client, json, { name, why, scope: 'set', timeoutMs })
    const said = outcome.state === 'pending' ? 'expired' : outcome.state
    if (json) {
      console.log(JSON.stringify({ name, state: said }))
    } else {
      console.log(`${name} ${said}`)
    }
    process.exitCode = said === 'set' ? 0 : 1
  }
}
