import { spawnProcess } from '@orca/process-host'
import {
  forceTerminateProcessTree,
  signalProcessTree
} from '@orca/process-host/process-tree-termination'
import { randomBytes } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import {
  foldDarwinPrivateTmp,
  normalizeRuntimePathForLocalPlatform
} from '#shared/file-access/cross-platform-path'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { createOutputSink } from '@orca/process-host/bounded-output-sink'
import { readFetchResponseJsonWithinLimit } from '#shared/network/fetch-response-body'
import { cancelUnreadResponseBody } from '../../lib/unread-response-body'
import type { ProviderChild } from '../../provider-process/provider-child'
import { createProviderSpawnSpec } from '../../provider-process/provider-process-supervisor'
import { stopSupervisedChildProcess } from '../../provider-process/supervised-child-process-stop'
import { spawnProviderProcess } from '../../provider-process/provider-process-spawn'

const OPENCODE_PREFLIGHT_KILL_SITE = 'opencode-launch-model-preflight'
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

function normalizeProbeDirectory(directory: string, platform: NodeJS.Platform): string {
  return foldDarwinPrivateTmp(normalizeRuntimePathForLocalPlatform(directory, platform), platform)
}

/** `pending` is a valid reply for this directory whose primary agent has not loaded yet. */
export function parseAgentReply(
  directory: string | readonly string[],
  reply: unknown,
  platform: NodeJS.Platform = process.platform
): OpenCodeLaunchModelContext | 'pending' | null {
  const agents = agentResponse.safeParse(reply)
  if (!agents.success) {
    return null
  }
  const actual = normalizeProbeDirectory(agents.data.location.directory, platform)
  const expected = typeof directory === 'string' ? [directory] : directory
  if (!expected.some((candidate) => normalizeProbeDirectory(candidate, platform) === actual)) {
    return null
  }
  const primary = agents.data.data
    .map((item) => agent.safeParse(item))
    .find((item) => item.success && item.data.mode !== 'subagent' && !item.data.hidden)
  return primary?.success ? { primaryAgent: primary.data.id } : 'pending'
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
  child.on('error', () => {
    failed = true
  })
  child.once('exit', () => {
    rootExited = true
    failed = true
  })
  child.stdout.on('data', output.write)
  child.stdout.on('error', () => {
    failed = true
  })
  child.stderr.on('error', () => {
    failed = true
  })
  child.stderr.resume()
  child.stdin.on('error', () => {
    failed = true
  })
  child.stdin.end()
  let context: OpenCodeLaunchModelContext | null = null
  let stopped = false
  try {
    if (child.ownerScopeReady) {
      await waitForPromiseWithSignal(child.ownerScopeReady, options.signal)
    }
    const signal = AbortSignal.any([
      AbortSignal.timeout(10_000),
      ...(options.signal ? [options.signal] : [])
    ])
    while (!failed && !signal.aborted && !output.truncated()) {
      const address = output
        .text()
        .match(/^server listening on (http:\/\/127\.0\.0\.1:\d+)\s*$/m)?.[1]
      if (address) {
        const read = async (endpoint: string): Promise<unknown> => {
          const url = new URL(`/api/${endpoint}`, address)
          url.searchParams.set('location[directory]', options.cwd)
          const response = await fetch(url, {
            headers: {
              Authorization: `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`
            },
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
        // OpenCode 2.4+ activates plugins after it starts serving, so /api/agent can briefly
        // list no primary agent; the shared signal bounds this re-poll.
        // OpenCode echoes the resolved directory, which can strip trailing slashes or follow symlinks.
        const resolvedCwd = await realpath(options.cwd).catch(() => null)
        const expectedDirectories =
          resolvedCwd && resolvedCwd !== options.cwd ? [options.cwd, resolvedCwd] : [options.cwd]
        let reply = parseAgentReply(expectedDirectories, await read('agent'))
        while (reply === 'pending' && !failed) {
          await delay(250, undefined, { signal })
          reply = parseAgentReply(expectedDirectories, await read('agent'))
        }
        context = reply === 'pending' ? null : reply
        break
      }
      await delay(100, undefined, { signal })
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
