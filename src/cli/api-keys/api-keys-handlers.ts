/**
 * `orca keys list`, `orca http --key` and `orca keys run`. The first two never hold a value here.
 *
 * `keys run` spawns the program in this CLI process, not in Orca: the program must run where the
 * caller runs it (its cwd, PATH, virtualenv, terminal and stdin), and its output must stream as it
 * comes. The values arrive over the local, authenticated runtime socket into this process's memory
 * and go only into the child's environment: never argv, never the printed result, never a file.
 */
import { spawnProcess } from '@orca/process-host'
import { readFile, writeFile } from 'node:fs/promises'
import type {
  ApiKeyHttpResult,
  ApiKeyListResult,
  ApiKeyRunEnvResult
} from '../../shared/api-keys/api-key-call-types'
import {
  API_KEY_CALL_RPC_TIMEOUT_MS,
  API_KEY_HTTP_MAX_REQUEST_BYTES
} from '../../shared/api-keys/api-key-call-types'
import { ApiKeyStreamScrubber } from '../../shared/api-keys/api-key-scrub'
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
import { RuntimeClientError } from '../runtime/connection/types'

function assertLocalRuntime({ client }: HandlerContext): void {
  if (client.isRemote) {
    throw new RuntimeClientError(
      'api_keys_unsupported',
      'API keys work only with Orca on this computer, not through a paired or remote Orca.'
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

async function readStdin(): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of process.stdin) {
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
    const bytes = await readFile(resolveCallerFilePath(file, context.cwd))
    if (bytes.length > API_KEY_HTTP_MAX_REQUEST_BYTES) {
      throw new RuntimeClientError('invalid_argument', 'The request body is over 512 KiB.')
    }
    return bytes.toString('base64')
  }
  return fromStdin ? (await readStdin()).toString('base64') : undefined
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

/** Pipes one child stream to ours with every copy of a key replaced. */
function pipeScrubbed(
  from: NodeJS.ReadableStream | null,
  to: NodeJS.WritableStream,
  values: readonly string[]
): Promise<void> {
  if (!from) {
    return Promise.resolve()
  }
  const scrubber = new ApiKeyStreamScrubber(values)
  return new Promise((resolve) => {
    from.on('data', (chunk: Buffer) => {
      const clean = scrubber.push(chunk)
      if (clean.length > 0) {
        to.write(clean)
      }
    })
    from.on('end', () => {
      const rest = scrubber.finish()
      if (rest.length > 0) {
        to.write(rest)
      }
      resolve()
    })
    from.on('error', () => resolve())
  })
}

const SIGNAL_NUMBERS: Record<string, number> = {
  SIGHUP: 1,
  SIGINT: 2,
  SIGQUIT: 3,
  SIGKILL: 9,
  SIGTERM: 15
}

/** Runs the command with only these values added; resolves with the exit code to pass through. */
export async function runWithKeyEnv(
  command: readonly string[],
  env: Record<string, string>,
  cwd: string,
  io: {
    stdout: NodeJS.WritableStream
    stderr: NodeJS.WritableStream
  } = process
): Promise<number> {
  const values = Object.values(env)
  // Same file lookup as Orca's other spawns (Windows .cmd shims included); stdin stays the caller's.
  const child = spawnProcess({
    program: command[0],
    args: command.slice(1),
    cwd,
    env: { ...process.env, ...env },
    stdio: ['inherit', 'pipe', 'pipe']
  })
  const forward = (signal: NodeJS.Signals) => () => child.kill(signal)
  const onInt = forward('SIGINT')
  const onTerm = forward('SIGTERM')
  process.on('SIGINT', onInt)
  process.on('SIGTERM', onTerm)
  try {
    const piped = Promise.all([
      pipeScrubbed(child.stdout, io.stdout, values),
      pipeScrubbed(child.stderr, io.stderr, values)
    ])
    const exit = await new Promise<number>((resolve) => {
      child.on('error', (error: NodeJS.ErrnoException) => {
        io.stderr.write(`orca keys run: could not start ${command[0]} (${error.code ?? 'error'})\n`)
        resolve(error.code === 'ENOENT' ? 127 : 126)
      })
      child.on('close', (code, signal) => {
        resolve(code ?? (signal ? 128 + (SIGNAL_NUMBERS[signal] ?? 1) : 1))
      })
    })
    await piped
    return exit
  } finally {
    process.off('SIGINT', onInt)
    process.off('SIGTERM', onTerm)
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
    const printed = await withOutputFile(
      response.result,
      getOptionalStringFlag(context.flags, 'output'),
      context.cwd
    )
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
    const response = await context.client.call<ApiKeyRunEnvResult>(
      'apiKeys.runEnv',
      { keys, program: command[0], ...botTokenParam() },
      { timeoutMs: API_KEY_CALL_RPC_TIMEOUT_MS }
    )
    const result = response.result
    if (result.status !== 'ok') {
      // Only a refusal is printed; an ok result holds values and goes nowhere but the child's env.
      printResult(
        { ...response, result },
        context.json,
        (refused) => `status: ${refused.status}\n${refused.detail}`
      )
      process.exitCode = 1
      return
    }
    process.exitCode = await runWithKeyEnv(command, result.env, context.cwd)
  }
}
