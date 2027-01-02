import { RUNTIME_IDLE_STOPPED_ERROR_CODE } from '#shared/remote-runtime/orcad-lifecycle/orcad-idle-stop-signal'
import { quoteStartupArg } from '#shared/agent-launch/startup/tui-agent-startup-shell'
import { quotePosixShellDoubleQuotedApostrophe } from '../../../shared/shell/launch/shell-argument-quoting'
import { rewordClientError } from '../../runtime/connection/client-error-recovery'
import { RuntimeClientError } from '../../runtime/connection/types'
import {
  forwardedWorkerStartServer,
  recoverableOrchestrationArgs,
  resolveOrchestrationCliExecutable
} from './orchestration-recovery-command'
import { quoteWindowsCmdArgument } from '@orca/process-host/windows-command-line'
import {
  escapePowerShellNativeArgQuotesExpression,
  quotePowerShellLiteral,
  selfQuotePowerShellNativeArgExpression
} from '../../../shared/shell/launch/powershell-native-argument'
import { resolveWindowsCliShell } from '../../arguments/shell-command-quote'
import type { AgentStartupShell } from '../../../shared/agent-launch/startup/tui-agent-startup-shell'

export function orchestrationMutationRecoveryError(
  error: unknown,
  {
    unsent = false,
    flags,
    method
  }: {
    unsent?: boolean
    flags?: ReadonlyMap<string, string | boolean>
    method?: string
  } = {}
): unknown {
  if (!(error instanceof RuntimeClientError)) {
    return error
  }
  const data = objectRecord(error.data)
  const unsentTo = unsentStartServer(data, flags, method)
  const idleStart = unsentTo && error.code === RUNTIME_IDLE_STOPPED_ERROR_CODE
  if (!idleStart && !isUnknownMutationOutcomeCode(error.code)) {
    return error
  }
  const requestId = data?.orchestrationRequestId
  if (typeof requestId !== 'string' || requestId.length === 0) {
    return error
  }
  // The same mail is still being admitted on the paired server; only the same request id joins it.
  const inProgress = error.code === 'delivery_in_progress'
  const notSent = unsent || unsentTo
  const dispatchId = typeof data?.dispatchId === 'string' ? data.dispatchId : undefined
  const parsedOriginalCommand = commandParts(data?.originalCommand)
  const originalCommand = parsedOriginalCommand
    ? recoverableOrchestrationArgs(parsedOriginalCommand)
    : undefined
  const safeData = { ...data }
  delete safeData.originalCommand
  if (!unsentTo) {
    delete safeData.startSent
  }
  const retryCommand = originalCommand
    ? [...originalCommand, '--retry-request', requestId]
    : undefined
  const executable = originalCommand?.[0] ?? resolveOrchestrationCliExecutable()
  // A command forwarded to a paired server keeps its receipt there; else ask the Orca it chose.
  const receiptServer =
    typeof data?.server === 'string'
      ? data.server
      : method === 'orchestration.workerStart' && !unsent
        ? forwardedWorkerStartServer(flags)
        : undefined
  const target = recoveryTargetArgs(flags)
  const receiptTarget = receiptServer ? [...target, '--on', receiptServer] : target
  // Without a dispatch id, query by request id to inspect the outcome before retrying a mutation.
  const query = dispatchId
    ? [executable, 'orchestration', 'worker-show', '--dispatch', dispatchId, ...target, '--json']
    : [
        executable,
        'orchestration',
        'request-show',
        '--request',
        requestId,
        ...receiptTarget,
        '--json'
      ]
  // Without the pairing code it would ask a different Orca, whose answer would mislead.
  const queryCommand = typeof flags?.get('pairing-code') === 'string' ? undefined : query
  const recovery = {
    orchestrationRequestId: requestId,
    ...(dispatchId ? { dispatchId } : {}),
    ...(queryCommand ? { queryCommand } : {}),
    ...(retryCommand ? { retryCommand } : {}),
    recoveryBlocked: !retryCommand,
    disposition: inProgress ? 'in_progress' : notSent ? 'not_sent' : 'outcome_unknown',
    workerDeathInferred: false
  }
  const retryStep = retryCommand
    ? dispatchId
      ? `After inspecting the Dispatch, if keyed recovery is still needed, run ${renderCommand(retryCommand)} from this same terminal. --retry-request reuses the same operation identity so Orca can replay, join, or safely recover it without starting a separate duplicate.`
      : `If request-show reports completed or pending, run ${renderCommand(retryCommand)} from this same terminal. --retry-request reuses the same operation identity so Orca can replay, join, or safely recover it without starting a separate duplicate. If request-show reports absent, inspect the affected state before deciding whether to retry; absence does not prove a retry is safe.`
    : 'Recovery is blocked until the exact original command is available; no retry command was emitted.'
  const readsStdin = retryCommand?.some(
    (arg, i) => arg === '-' && /^--[\w-]+-file$/.test(retryCommand[i - 1] ?? '')
  )
  const nextSteps = [
    ...(inProgress && retryCommand
      ? [
          `In a moment, run ${renderCommand(retryCommand)} from this same terminal. --retry-request resends the same message, so it is delivered once; a fresh send would be a second message.`
        ]
      : notSent
        ? [
            `Once ${unsentTo ?? 'Orca'} responds, run ${retryCommand ? renderCommand(retryCommand) : `the same original command with --retry-request ${requestId}`} from this same terminal. --retry-request keeps the same operation identity, so the rerun cannot apply it twice.`
          ]
        : [
            queryCommand
              ? `Run ${renderCommand(queryCommand)} before retrying.`
              : `Run ${renderCommand(query)} with the same --pairing-code this command used (it is not repeated here) before retrying.`,
            retryStep
          ]),
    ...(readsStdin ? ['Pipe the same input into the retry again; it reads stdin.'] : [])
  ]
  const message = [
    stripUnsafeRetryAdvice(error.message, requestId),
    inProgress
      ? undefined
      : unsent
        ? 'Nothing was sent: Orca did not answer the check that runs before the orchestration mutation, so the mutation did not run.'
        : unsentTo
          ? `This command sent nothing to ${unsentTo}, so it started no worker.`
          : 'The orchestration mutation may already have taken effect; do not assume it failed.',
    ...nextSteps,
    typeof data?.failedStage === 'string' ? `Failed stage: ${data.failedStage}.` : undefined,
    Array.isArray(data?.residualResources)
      ? `Residual resources: ${JSON.stringify(data.residualResources)}.`
      : undefined
  ].filter((line): line is string => line !== undefined)
  const recoveredData = {
    ...safeData,
    orchestrationRequestId: requestId,
    ...(originalCommand ? { originalCommand } : {}),
    recovery,
    nextSteps
  }
  return rewordClientError(error, message.join('\n'), recoveredData)
}

function recoveryTargetArgs(flags?: ReadonlyMap<string, string | boolean>): string[] {
  // An outer --on send goes through the caller's Orca, suppressing any ambient pairing.
  if (flags?.has('on')) {
    return ['--environment', 'local']
  }
  const environment = flags?.get('environment')
  return typeof environment === 'string' ? ['--environment', environment] : []
}

function isUnknownMutationOutcomeCode(code: string): boolean {
  return [
    'runtime_unavailable',
    'remote_runtime_unavailable',
    'runtime_timeout',
    'invalid_runtime_response',
    'delivery_in_progress'
  ].includes(code)
}

function objectRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : undefined
}

function commandParts(value: unknown): string[] | undefined {
  if (Array.isArray(value) && value.every((part) => typeof part === 'string')) {
    return [...value]
  }
  if (typeof value === 'string' && value.length > 0) {
    return parseCommandLine(value)
  }
  return undefined
}

function parseCommandLine(value: string): string[] | undefined {
  const parts: string[] = []
  let part = ''
  let quote: "'" | '"' | undefined
  let tokenStarted = false
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index]
    if (quote === "'") {
      if (character === "'") {
        quote = undefined
      } else {
        part += character
      }
      tokenStarted = true
      continue
    }
    if (quote === '"') {
      if (character === '"') {
        quote = undefined
      } else if (character === '\\' && ['"', '\\'].includes(value[index + 1] ?? '')) {
        part += value[++index]
      } else {
        part += character
      }
      tokenStarted = true
      continue
    }
    if (character === "'" || character === '"') {
      quote = character
      tokenStarted = true
    } else if (/\s/.test(character)) {
      if (tokenStarted) {
        parts.push(part)
        part = ''
        tokenStarted = false
      }
    } else if (character === '\\' && [' ', '\\', "'", '"'].includes(value[index + 1] ?? '')) {
      part += value[++index]
      tokenStarted = true
    } else {
      part += character
      tokenStarted = true
    }
  }
  if (quote !== undefined) {
    return undefined
  }
  if (tokenStarted) {
    parts.push(part)
  }
  return parts.length > 0 ? parts : undefined
}

export function renderCommand(
  command: readonly string[],
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env
): string {
  // A cmd user with a global SHELL keeps cmd hints, so PROMPT wins over SHELL here.
  const shell =
    platform === 'win32' ? resolveWindowsCliShell(env, { promptMeansCmd: true }) : 'posix'
  if (shell === 'powershell') {
    return renderPowerShellCommand(command)
  }
  return command.map((value) => quoteRecoveryArgument(value, shell)).join(' ')
}

export function renderResolvedOrchestrationCommand(
  command: string,
  executable = resolveOrchestrationCliExecutable(),
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env
): string {
  const parts = parseCommandLine(command)
  if (parts?.[0] !== 'orca') {
    return command
  }
  return renderCommand([executable, ...parts.slice(1)], platform, env)
}

// PowerShell 5.1 drops empty args, strips quotes, and lets trailing backslashes escape synthesized closing quotes.
const POWERSHELL_5_LEGACY_ARG_ESCAPE = String.raw`if ($_ -eq '') { '""' } elseif ($_ -match '["\\]') { ${selfQuotePowerShellNativeArgExpression('$_')} } else { $_ }`
// pwsh before 7.3 (no $PSNativeCommandArgumentPassing) also drops empty args and strips quotes, but quotes spaced args
// itself, doubles their trailing backslashes, and skips backslash-escaped quotes when deciding whether to quote.
const PWSH_LEGACY_ARG_ESCAPE = `if ($_ -eq '') { '""' } else { ${escapePowerShellNativeArgQuotesExpression('$_')} }`

// Barewords PowerShell passes verbatim: a leading digit parses as a number, and `.` or `:` after a dash splits the parameter.
const SAFE_POWERSHELL_PROGRAM = /^[A-Za-z][\w.-]*$/
const SAFE_POWERSHELL_ARGUMENT = /^(?:[A-Za-z][\w.-]*|--?[A-Za-z][\w-]*)$/

function renderPowerShellCommand(command: readonly string[]): string {
  if (command.length === 0) {
    return ''
  }
  const [program, ...args] = command
  const quotedProgram = quotePowerShellLiteral(program)
  if (!args.some((arg) => arg === '' || arg.includes('"') || arg.endsWith('\\'))) {
    // Plain hints stay shell-neutral, so a misdetected shell still runs them.
    const bareArgs = args.map((arg) =>
      SAFE_POWERSHELL_ARGUMENT.test(arg) ? arg : quotePowerShellLiteral(arg)
    )
    return SAFE_POWERSHELL_PROGRAM.test(program)
      ? [program, ...bareArgs].join(' ')
      : `& ${[quotedProgram, ...bareArgs].join(' ')}`
  }
  const argList = args.map(quotePowerShellLiteral).join(', ')
  return `& { $a = @(${argList}); if (Test-Path variable:PSNativeCommandArgumentPassing) { $PSNativeCommandArgumentPassing = 'Standard' } elseif ($PSVersionTable.PSVersion.Major -lt 6) { $a = @($a | ForEach-Object { ${POWERSHELL_5_LEGACY_ARG_ESCAPE} }) } else { $a = @($a | ForEach-Object { ${PWSH_LEGACY_ARG_ESCAPE} }) }; if ($MyInvocation.ExpectingInput) { $input | & ${quotedProgram} @a } else { & ${quotedProgram} @a } }`
}

// Characters literal in cmd, batch shims and CommandLineToArgvW.
const SAFE_WINDOWS_CMD_TOKEN = /^[A-Za-z0-9_.-]+$/

function quoteRecoveryArgument(
  value: string,
  shell: Exclude<AgentStartupShell, 'powershell'>
): string {
  if (shell === 'cmd') {
    if (SAFE_WINDOWS_CMD_TOKEN.test(value)) {
      return value
    }
    // cmd expands %VAR% inside double quotes; its argv encoder must escape percent pairs too.
    return quoteWindowsCmdArgument(value)
  }
  return shellQuote(value)
}

function shellQuote(value: string): string {
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(value)) {
    return value
  }
  return value.includes('\\')
    ? quoteStartupArg(value, 'posix')
    : quotePosixShellDoubleQuotedApostrophe(value)
}

function stripUnsafeRetryAdvice(message: string, requestId: string): string {
  return message
    .replace(' Restart Orca and try again.', '')
    .replace(' Retry the command.', '')
    .replace(` Orchestration mutation request ID: ${requestId}.`, '')
}

/** Receipts name recovery commands as `orca …`; resolve them for this install before any output, JSON included. */
export function withResolvedNextCommands<T extends { nextCommands?: string[] }>(receipt: T): T {
  return receipt.nextCommands
    ? {
        ...receipt,
        nextCommands: receipt.nextCommands.map((command) =>
          renderResolvedOrchestrationCommand(command)
        )
      }
    : receipt
}

/** The server a start was never sent to. A retry's earlier try may have been, so it never counts. */
function unsentStartServer(
  data: Record<string, unknown> | undefined,
  flags: ReadonlyMap<string, string | boolean> | undefined,
  method: string | undefined
): string | undefined {
  return method === 'orchestration.workerStart' &&
    data?.startSent === false &&
    typeof data.server === 'string' &&
    !flags?.has('retry-request')
    ? data.server
    : undefined
}
