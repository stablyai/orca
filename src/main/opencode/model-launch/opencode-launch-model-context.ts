import { spawnProcess } from '@orca/process-host'
import {
  forceTerminateProcessTree,
  signalProcessTree
} from '@orca/process-host/process-tree-termination'
import { randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import { createOutputSink } from '@orca/process-host/bounded-output-sink'
import { readFetchResponseJsonWithinLimit } from '../../../shared/network/fetch-response-body'
import { cancelUnreadResponseBody } from '../../lib/unread-response-body'
import type { ProviderChild } from '../../provider-process/provider-child'
import { createProviderSpawnSpec } from '../../provider-process/provider-process-supervisor'
import { stopSupervisedChildProcess } from '../../provider-process/supervised-child-process-stop'
import { spawnProviderProcess } from '../../provider-process/provider-process-spawn'

const OPENCODE_PREFLIGHT_KILL_SITE = 'opencode-launch-model-preflight'
const PREFLIGHT_POLL_INTERVAL_MS = 100
const SUPERVISOR_PIPE_CLOSE_MS = 1_000

const agent = lazyZodSchema(() =>
  z.object({
    id: z.string().min(1),
    mode: z.string().optional(),
    hidden: z.boolean().optional()
  })
)
const location = lazyZodSchema(() => z.object({ directory: z.string() }))
const agentResponse = lazyZodSchema(() => z.object({ location, data: z.unknown().array() }))

export type OpenCodeLaunchModelContext = {
  primaryAgent: string
}

type ParsedAgentResponse =
  | { kind: 'ready'; context: OpenCodeLaunchModelContext }
  | { kind: 'pending' }
  | { kind: 'invalid' }

function classifyOpenCodeAgentResponse(options: {
  directory: string
  agents: unknown
}): ParsedAgentResponse {
  const agents = agentResponse.safeParse(options.agents)
  if (!agents.success || agents.data.location.directory !== options.directory) {
    return { kind: 'invalid' }
  }
  const parsedEntries = agents.data.data.map((item) => agent.safeParse(item))
  const primary = parsedEntries.find(
    (item) => item.success && item.data.mode !== 'subagent' && !item.data.hidden
  )
  if (primary?.success) {
    return { kind: 'ready', context: { primaryAgent: primary.data.id } }
  }
  if (parsedEntries.length > 0 && parsedEntries.every((item) => !item.success)) {
    return { kind: 'invalid' }
  }
  return { kind: 'pending' }
}

export function parseOpenCodeLaunchModelContext(options: {
  directory: string
  agents: unknown
}): OpenCodeLaunchModelContext | null {
  const parsed = classifyOpenCodeAgentResponse(options)
  return parsed.kind === 'ready' ? parsed.context : null
}

export async function probeOpenCodeLaunchModelContext(options: {
  executable: string
  cwd: string
  env: NodeJS.ProcessEnv
  signal?: AbortSignal
}): Promise<OpenCodeLaunchModelContext | null> {
  const password = randomBytes(32).toString('base64url')
  const spawnSpec = createProviderSpawnSpec(
    {
      command: options.executable,
      args: ['serve', '--hostname', '127.0.0.1', '--port', '0'],
      cwd: options.cwd
    },
    {
      ...options.env,
      OPENCODE_SERVER_USERNAME: 'opencode',
      OPENCODE_SERVER_PASSWORD: password
    },
    process.platform,
    // opencode serve ignores stdin EOF; POSIX supervision must stop it with Orca.
    { lifetime: 'one-shot' }
  )
  // Only Windows runs unsupervised. Do not detach: that drops the hidden console, so every
  // console program opencode starts would open its own window.
  const unsupervisedChild = !spawnSpec.supervised
    ? spawnProcess({
        program: spawnSpec.program,
        args: spawnSpec.args,
        cwd: options.cwd,
        env: spawnSpec.env,
        stdio: ['pipe', 'pipe', 'pipe']
      })
    : null
  const child: ProviderChild = unsupervisedChild ?? spawnProviderProcess(spawnSpec)
  const output = createOutputSink(4096)
  let childClosed = false
  let rootExited = false
  const closed = new Promise<boolean>((resolve) => {
    child.once('close', () => {
      childClosed = true
      resolve(true)
    })
  })
  let failed = false
  const childFailed = new AbortController()
  const markFailed = (): void => {
    failed = true
    childFailed.abort()
  }
  child.on('error', markFailed)
  child.once('exit', () => {
    rootExited = true
    markFailed()
  })
  child.stdout.on('data', output.write)
  child.stdout.on('error', markFailed)
  child.stderr.on('error', markFailed)
  child.stderr.resume()
  child.stdin.on('error', markFailed)
  child.stdin.end()
  let context: OpenCodeLaunchModelContext | null = null
  let stopped = false
  try {
    if (child.ownerScopeReady) {
      await waitForPromiseWithSignal(child.ownerScopeReady, options.signal)
    }
    const signal = AbortSignal.any([
      AbortSignal.timeout(10_000),
      childFailed.signal,
      ...(options.signal ? [options.signal] : [])
    ])
    let address: string | undefined
    while (!failed && !signal.aborted && !output.truncated()) {
      address = output.text().match(/^server listening on (http:\/\/127\.0\.0\.1:\d+)\s*$/m)?.[1]
      if (address) {
        break
      }
      await delay(PREFLIGHT_POLL_INTERVAL_MS, undefined, { signal })
    }
    if (address && !failed && !signal.aborted) {
      const url = new URL('/api/agent', address)
      url.searchParams.set('location[directory]', options.cwd)
      const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`
      const readAgents = async (): Promise<unknown> => {
        const response = await fetch(url, {
          headers: { Authorization: authorization },
          redirect: 'error',
          signal
        })
        try {
          if (!response.ok) {
            throw new Error('OpenCode model preflight refused')
          }
          return await readFetchResponseJsonWithinLimit<unknown>(response, 1_048_576)
        } finally {
          await cancelUnreadResponseBody(response)
        }
      }
      while (!failed && !signal.aborted) {
        const agents = await readAgents()
        if (failed || signal.aborted) {
          break
        }
        const parsed = classifyOpenCodeAgentResponse({
          directory: options.cwd,
          agents
        })
        if (parsed.kind === 'ready') {
          context = parsed.context
          break
        }
        if (parsed.kind === 'invalid' || failed || signal.aborted) {
          break
        }
        await delay(PREFLIGHT_POLL_INTERVAL_MS, undefined, { signal })
      }
    }
  } catch {
    context = null
  } finally {
    if (spawnSpec.supervised) {
      stopped = await stopSupervisedPreflight(child, closed)
    } else if (unsupervisedChild) {
      if (!childClosed && !rootExited) {
        await signalProcessTree(unsupervisedChild, 'SIGTERM')
      }
      stopped = childClosed || (await withTimeout(closed, 1_500, false))
      // A reaped root's PID can be reused while descendants still hold its pipes.
      if (!stopped && !rootExited) {
        stopped = await forceTerminateProcessTree(unsupervisedChild)
      }
    }
  }
  return stopped ? context : null
}

/** Group cleanup evidence is independent of the CLI exit status. */
async function stopSupervisedPreflight(
  child: ProviderChild,
  closed: Promise<boolean>
): Promise<boolean> {
  // A canceled deferred owner closes without emitting a process exit.
  if (child.ownerScopeReady && !child.pid) {
    child.kill()
    if (await withTimeout(closed, SUPERVISOR_PIPE_CLOSE_MS, false)) {
      return child.groupVerdict === 'exited'
    }
  }
  if (!child.pid && !child.ready) {
    return true
  }
  const { root } = await stopSupervisedChildProcess(child, {
    site: OPENCODE_PREFLIGHT_KILL_SITE
  })
  if (root !== 'exited' || child.groupVerdict !== 'exited') {
    return false
  }
  return withTimeout(closed, SUPERVISOR_PIPE_CLOSE_MS, false)
}
