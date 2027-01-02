// GJC runs every session of one agent folder under a detached broker the first `gjc` starts. Orca
// ends a chat's whole process tree, so a broker a chat started would take the other chats with it.

import { spawnProcess } from '@orca/process-host'
import { mkdir } from 'node:fs/promises'
import { ORCA_SHARED_TOOL_PROCESS_PROVIDER_ENV } from '#shared/agent-session/lifecycle/launch/agent-session-caller-env'
import type { AcpSharedProcessLaunch } from '../acp/launch/acp-account-binding'
import { sealSharedToolProcessChild } from '../runtime/agent-session/environment/structured-session-child-env'
import { resolveProviderChildEnv } from '../provider-process/provider-process-launch'
import { gajaeCodeUserHome, resolveGajaeCodeHomeForEnv } from './gajae-code-configured-model'

const ANSWER_TIMEOUT_MS = 20_000

type BrokerLaunch = Required<AcpSharedProcessLaunch> & { agentDir: string }

function resolveBrokerLaunch({
  command = 'gjc',
  prefixArgs = [],
  env,
  envToDelete = []
}: AcpSharedProcessLaunch): BrokerLaunch {
  const agentDir = resolveGajaeCodeHomeForEnv(env, gajaeCodeUserHome(env))
  return { command, prefixArgs, env, envToDelete, agentDir }
}

const starting = new Map<string, Promise<void>>()

/** Starts the agent folder's broker, unless one runs, outside every chat's process tree. */
export function startGajaeCodeBroker(shared: AcpSharedProcessLaunch): Promise<void> {
  const launch = resolveBrokerLaunch(shared)
  const key = [launch.command, ...launch.prefixArgs, launch.agentDir].join('\0')
  const running = starting.get(key)
  if (running) {
    return running
  }
  const start = askBroker(launch, ['list', '--scope', 'cwd'])
    .then(() => undefined)
    .catch((error: unknown) => {
      throw new Error(
        `Orca could not start the Gajae Code session broker outside the chat's process tree: ${String(error)}`,
        { cause: error }
      )
    })
    .finally(() => starting.delete(key))
  starting.set(key, start)
  return start
}

/** One `gjc sdk session` command's JSON answer, a refusal included. */
export async function runGajaeCodeSessionCommand(
  shared: AcpSharedProcessLaunch,
  args: readonly string[],
  input: string
): Promise<unknown> {
  return JSON.parse(await askBroker(resolveBrokerLaunch(shared), args, input))
}

/** The first line the command prints; it may linger for half a minute after starting a broker. */
async function askBroker(
  launch: BrokerLaunch,
  args: readonly string[],
  input = ''
): Promise<string> {
  const { agentDir } = launch
  // The broker never runs in a chat's folder: it would load that project's `.env` for every chat.
  await mkdir(agentDir, { recursive: true, mode: 0o700 })
  const { env, envToDelete } = sealSharedToolProcessChild(launch.env, launch.envToDelete)
  const child = spawnProcess({
    program: launch.command,
    args: [...launch.prefixArgs, 'sdk', 'session', ...args, '--agent-dir', agentDir],
    cwd: agentDir,
    env: resolveProviderChildEnv(
      {
        env: {
          ...env,
          GJC_CODING_AGENT_DIR: agentDir,
          [ORCA_SHARED_TOOL_PROCESS_PROVIDER_ENV]: 'gajae-code'
        },
        envToDelete: envToDelete.filter((key) => key !== ORCA_SHARED_TOOL_PROCESS_PROVIDER_ENV)
      },
      process.env
    ),
    stdio: ['pipe', 'pipe', 'ignore']
  })
  const { promise, resolve, reject } = Promise.withResolvers<string>()
  const timer = setTimeout(
    () => reject(new Error(`gjc sdk session ${args[0]} did not answer`)),
    ANSWER_TIMEOUT_MS
  )
  let answer = ''
  child.on('error', reject)
  child.on('close', (code) =>
    reject(new Error(`gjc sdk session ${args[0]} exited with ${code} before it answered`))
  )
  child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
    answer += chunk
    const end = answer.indexOf('\n')
    if (end !== -1) {
      resolve(answer.slice(0, end))
    }
  })
  child.stdin?.on('error', () => undefined).end(input)
  try {
    return await promise
  } finally {
    clearTimeout(timer)
    child.stdout?.destroy()
    child.kill()
  }
}
