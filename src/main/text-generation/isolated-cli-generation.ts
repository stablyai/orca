import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TuiAgent } from '../../shared/agent-launch/catalog/tui-agent'
import { runGenerationRequest } from './agent-generation-request'
import { spawnSourceControlAgent } from './execution/source-control-agent-launch'
import { cancelLocalGeneration } from './execution/source-control-generation-lanes'

export async function runIsolatedGeneration(input: {
  agent: TuiAgent
  model: string
  effort?: string
  prompt: string
  command: string
  env: NodeJS.ProcessEnv
  signal?: AbortSignal
  current: () => boolean
}) {
  const { agent, model, effort, prompt, command, env, signal, current } = input
  signal?.throwIfAborted()
  const cwd = await mkdtemp(join(tmpdir(), 'orca-isolated-generation-'))
  const operation = 'pipeline-draft'
  const cancel = () => cancelLocalGeneration(operation, cwd)
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    signal?.throwIfAborted()
    return await runGenerationRequest({
      params: { agentId: agent, model, thinkingLevel: effort },
      isolatedCommand: command,
      prompt,
      target: { kind: 'local', cwd, env },
      spawnAgent: spawnSourceControlAgent,
      operation,
      shouldExecute: () => !signal?.aborted && current()
    })
  } finally {
    signal?.removeEventListener('abort', cancel)
    await rm(cwd, { recursive: true, force: true })
  }
}
