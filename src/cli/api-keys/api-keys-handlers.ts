/**
 * `orca keys list`, `orca http --key` and `orca keys run`. None of them ever holds a key's value.
 *
 * `keys run` spawns the program in this CLI process, not in Orca: the program must run where the
 * caller runs it (its cwd, PATH, virtualenv, terminal and stdin), and its output must stream as it
 * comes. Its environment gets each key's placeholder and gateway address; Orca adds the key to the
 * requests it sends there. This process renews the run's grants while the child runs and ends them
 * when it exits.
 */
import { spawnProcess } from '@orca/process-host'
import { createReadStream } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { constants as osConstants } from 'node:os'
import type {
  ApiKeyHttpResult,
  ApiKeyListResult,
  ApiKeyRunLeaseResult,
  ApiKeyRunStartResult
} from '../../shared/api-keys/api-key-call-types'
import {
  API_KEY_CALL_RPC_TIMEOUT_MS,
  API_KEY_HTTP_MAX_REQUEST_BYTES
} from '../../shared/api-keys/api-key-call-types'
import { readInjectedBotToken } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import {
  getOptionalStringFlag,
  getRepeatedStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { resolveCallerFilePath } from '../arguments/caller-file-path'
import { trailingCommand } from '../arguments/trailing-command'
import { printResult } from '../output/command-result-output'
import { withLoopbackNoProxy } from '../../shared/network/loopback-no-proxy'
import { RuntimeClientError } from '../runtime/connection/types'

function assertLocalRuntime({ client }: HandlerContext): void {
  // A shell that forwards orca to the Orca host (ORCA_CLI_CWD) would run the program, and read and
  // write files, on that host rather than where the caller is.
  if (client.isRemote || process.env.ORCA_CLI_CWD) {
    throw new RuntimeClientError(
      'api_keys_unsupported',
      'API keys work only with Orca on this computer, not through a paired or remote Orca or a shell that forwards orca to the Orca host.'
    )
  }
}

function botTokenParam(): { botToken?: string } {
  // A bot run's token lets Orca know which bot asks, for a key that allows that bot.
  const botToken = readInjectedBotToken()
  return botToken ? { botToken } : {}
}

function formatList(result: ApiKeyListResult): string {
  if (result.status !== 'ok') {
    return `status: ${result.status}\n${result.detail}`
  }
  if (result.keys.length === 0) {
    return 'No API keys agents may use. The user adds them in Settings > API keys.'
  }
  return result.keys
    .map((key) => {
      const attach =
        key.attach.kind === 'header' ? `header ${key.attach.header}` : `query ${key.attach.param}`
      const env = key.envAllowed ? `env ${key.envName}` : 'no env'
      const uses =
        key.dailyLimit === null
          ? `${key.usedToday} used today`
          : `${key.usedToday}/${key.dailyLimit} used today`
      return `${key.name}  ${key.service}  ${key.allowedHosts.join(',')}  ${attach}  ${env}  ${key.allowedMethods.join(',')}  ${uses}`
    })
    .join('\n')
}

/** The request body from stdin or a file, refused once it passes the cap, before the rest is read. */
export async function readCappedRequestBody(source: AsyncIterable<unknown>): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of source) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
    size += bytes.length
    if (size > API_KEY_HTTP_MAX_REQUEST_BYTES) {
      throw new RuntimeClientError('invalid_argument', 'The request body is over 512 KiB.')
    }
    chunks.push(bytes)
  }
  return Buffer.concat(chunks)
}

async function requestBody(context: HandlerContext): Promise<string | undefined> {
  const fromStdin = context.flags.get('data-stdin') === true
  const file = getOptionalStringFlag(context.flags, 'data-file')
  if (fromStdin && file !== undefined) {
    throw new RuntimeClientError('invalid_argument', 'Pass --data-stdin or --data-file, not both.')
  }
  if (file !== undefined) {
    const path = resolveCallerFilePath(file, context.cwd)
    try {
      return (await readCappedRequestBody(createReadStream(path))).toString('base64')
    } catch (error) {
      // A file that can't be read is a bad argument, as elsewhere in the CLI; the cap keeps its own.
      if (error instanceof RuntimeClientError) {
        throw error
      }
      const reason = error instanceof Error && 'code' in error ? String(error.code) : String(error)
      throw new RuntimeClientError('invalid_argument', `Could not read ${path}: ${reason}`)
    }
  }
  return fromStdin ? (await readCappedRequestBody(process.stdin)).toString('base64') : undefined
}

type PrintedHttpResult =
  | ApiKeyHttpResult
  | {
      status: 'ok'
      response: {
        status: number
        headers: Record<string, string>
        bodyFile: string
        bodyBytes: number
      }
    }

function formatHttp(result: PrintedHttpResult): string {
  if (result.status !== 'ok') {
    return `status: ${result.status}\n${result.detail}`
  }
  const head = `HTTP ${result.response.status}`
  if ('bodyFile' in result.response) {
    return `${head}\nbody written to ${result.response.bodyFile} (${result.response.bodyBytes} bytes)`
  }
  return `${head}\n${result.response.bodyEncoding === 'base64' ? '(binary body, base64)\n' : ''}${result.response.body}`
}

async function withOutputFile(
  result: ApiKeyHttpResult,
  output: string | undefined,
  cwd: string
): Promise<PrintedHttpResult> {
  if (output === undefined || result.status !== 'ok') {
    return result
  }
  const path = resolveCallerFilePath(output, cwd)
  const bytes = Buffer.from(
    result.response.body,
    result.response.bodyEncoding === 'base64' ? 'base64' : 'utf8'
  )
  await writeFile(path, bytes)
  return {
    status: 'ok',
    response: {
      status: result.response.status,
      headers: result.response.headers,
      bodyFile: path,
      bodyBytes: bytes.length
    }
  }
}

/** The run's grants: renewed on a timer while the child runs, ended when it exits. */
export type ApiKeyRunLease = {
  renewEveryMs: number
  /** False once main says the run's grants are gone; renewing then stops. */
  renew: () => Promise<boolean>
  end: () => Promise<void>
}

/** Runs the command with the gateway variables added; resolves with the exit code to pass through. */
export async function runWithGatewayEnv(
  command: readonly string[],
  env: Record<string, string>,
  cwd: string,
  lease: ApiKeyRunLease
): Promise<number> {
  let child: ReturnType<typeof spawnProcess> | null = null
  const forward = (signal: NodeJS.Signals) => () => child?.kill(signal)
  const onInt = forward('SIGINT')
  const onTerm = forward('SIGTERM')
  let renewing: ReturnType<typeof setTimeout> | null = null
  const scheduleRenew = (): void => {
    renewing = setTimeout(() => {
      void lease
        .renew()
        // A missed renewal is retried; the lease outlasts a few of them.
        .catch(() => true)
        .then((live) => {
          if (live && renewing !== null) {
            scheduleRenew()
          }
        })
    }, lease.renewEveryMs)
  }
  const couldNotStart = (error: NodeJS.ErrnoException): number => {
    process.stderr.write(
      `orca keys run: could not start ${command[0]} (${error.code ?? 'error'})\n`
    )
    return error.code === 'ENOENT' ? 127 : 126
  }
  try {
    // Same file lookup as Orca's other spawns (Windows .cmd shims included); all stdio stays the
    // caller's. Loopback skips the caller's proxy, since the gateway is there.
    const started = spawnProcess({
      program: command[0],
      args: command.slice(1),
      cwd,
      env: withLoopbackNoProxy({ ...process.env, ...env }),
      stdio: 'inherit'
    })
    child = started
    process.on('SIGINT', onInt)
    process.on('SIGTERM', onTerm)
    scheduleRenew()
    return await new Promise<number>((resolve) => {
      started.on('error', (error: NodeJS.ErrnoException) => resolve(couldNotStart(error)))
      started.on('close', (code, signal) => {
        // A shell reports a program its signal ended as 128 plus the signal's number.
        resolve(code ?? (signal ? 128 + (osConstants.signals[signal] ?? 1) : 1))
      })
    })
  } catch (error) {
    // A spawn that throws at once (an argument Node refuses) ends the run's grants all the same.
    return couldNotStart(error instanceof Error ? error : new Error(String(error)))
  } finally {
    if (renewing !== null) {
      clearTimeout(renewing)
      renewing = null
    }
    process.off('SIGINT', onInt)
    process.off('SIGTERM', onTerm)
    await lease.end().catch(() => undefined)
  }
}

export const API_KEY_HANDLERS: Record<string, CommandHandler> = {
  'keys list': async (context) => {
    assertLocalRuntime(context)
    const result = await context.client.call<ApiKeyListResult>('apiKeys.list', {})
    printResult(result, context.json, formatList)
    if (result.result.status !== 'ok') {
      process.exitCode = 1
    }
  },
  http: async (context) => {
    assertLocalRuntime(context)
    const key = getRequiredStringFlag(context.flags, 'key')
    const url = getRequiredStringFlag(context.flags, 'url')
    const body = await requestBody(context)
    const method = getOptionalStringFlag(context.flags, 'method')
    // Read before the call: a bad --output must not fail after the request was sent.
    const output = getOptionalStringFlag(context.flags, 'output')
    const response = await context.client.call<ApiKeyHttpResult>(
      'apiKeys.http',
      {
        key,
        url,
        ...(method !== undefined ? { method } : {}),
        headers: getRepeatedStringFlag(context.flags, 'header'),
        ...(body !== undefined ? { body } : {}),
        ...botTokenParam()
      },
      // A person may be asked to confirm, so the call waits for them and then the API.
      { timeoutMs: API_KEY_CALL_RPC_TIMEOUT_MS }
    )
    const printed = await withOutputFile(response.result, output, context.cwd)
    printResult({ ...response, result: printed }, context.json, formatHttp)
    if (printed.status !== 'ok') {
      process.exitCode = 1
    }
  },
  'keys run': async (context) => {
    assertLocalRuntime(context)
    const keys = getRepeatedStringFlag(context.flags, 'key')
    const command = trailingCommand()
    if (keys.length === 0) {
      throw new RuntimeClientError('invalid_argument', 'Name at least one --key.')
    }
    if (!command || command.length === 0 || !command[0]) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Put the command after `--`: orca keys run --key NAME -- <command>.'
      )
    }
    const response = await context.client.call<ApiKeyRunStartResult>(
      'apiKeys.runStart',
      { keys, command, ...botTokenParam() },
      { timeoutMs: API_KEY_CALL_RPC_TIMEOUT_MS }
    )
    const result = response.result
    if (result.status !== 'ok') {
      printResult(
        { ...response, result },
        context.json,
        (refused) => `status: ${refused.status}\n${refused.detail}`
      )
      process.exitCode = 1
      return
    }
    const runId = result.runId
    process.exitCode = await runWithGatewayEnv(command, result.env, context.cwd, {
      renewEveryMs: result.renewEveryMs,
      renew: async () =>
        (await context.client.call<ApiKeyRunLeaseResult>('apiKeys.runRenew', { runId })).result
          .status === 'ok',
      end: async () => {
        await context.client.call<ApiKeyRunLeaseResult>('apiKeys.runEnd', { runId })
      }
    })
  }
}
