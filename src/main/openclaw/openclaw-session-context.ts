import { runProcess } from '@orca/process-host'
import { z } from 'zod'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'

function parseDirectory(directory: unknown) {
  return z
    .object({ agents: z.array(z.object({ id: z.string() })), defaultId: z.string().optional() })
    .parse(directory)
}

export function openClawSessionKey(
  sessionId: string,
  target: string | null | undefined,
  directory: unknown
): string {
  const { agents, defaultId } = parseDirectory(directory)
  const id = target === undefined ? defaultId : target
  if (!id || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id) || !agents.some((agent) => agent.id === id)) {
    throw new Error('Choose an available OpenClaw agent in bot settings.')
  }
  return `agent:${id}:orca-oc-${sessionId}`
}

export const resolveOpenClawSessionMeta: NonNullable<AcpLaunchSpec['resolveSessionMeta']> = async ({
  command,
  prefixArgs,
  cwd,
  env,
  signal,
  sessionId,
  botTarget
}) => {
  const directory = await readOpenClawAgents({ command, prefixArgs, cwd, env, signal })
  return { sessionKey: openClawSessionKey(sessionId, botTarget, directory) }
}

export async function readOpenClawAgents({
  command,
  prefixArgs,
  cwd,
  env,
  signal
}: {
  command: string
  prefixArgs: readonly string[]
  cwd: string
  env: Readonly<Record<string, string>>
  signal?: AbortSignal
}) {
  const result = await runProcess({
    program: command,
    args: [...prefixArgs, 'gateway', 'call', 'agents.list', '--json'],
    cwd,
    env: { ...env },
    signal,
    timeoutMs: 15000,
    maxOutputBytes: 1048576,
    killOnOutputLimit: true
  })
  if (result.code !== 0 || result.outputTruncated || result.timedOut) {
    throw new Error('Cannot list OpenClaw agents. Check the Gateway connection and credentials.')
  }
  return parseDirectory(JSON.parse(result.stdout))
}
