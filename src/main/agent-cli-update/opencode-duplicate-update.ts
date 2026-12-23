import type {
  AgentCliUpdate,
  AgentCliUpdateAgent
} from '../../shared/agent-launch/installation/agent-cli-update'
import { openCodePathsShareInstall } from '../preflight/opencode-duplicate-install'
import { findOwnAgentCli, type AgentCliUpdateSettings } from './agent-cli-own-install'
import type { AgentCliCheck } from './agent-cli-channel-lag'

function sameRealPath(left: string, right: string): boolean {
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}

/** One OpenCode install must not produce two update rows. Separate installs stay separate. */
export async function dedupeSameInstallOpenCodeUpdates<T extends { agent: AgentCliUpdateAgent }>(
  settings: AgentCliUpdateSettings,
  updates: readonly AgentCliUpdate[],
  current: readonly AgentCliUpdateAgent[],
  channelLags: readonly T[]
): Promise<{
  updates: AgentCliUpdate[]
  current: AgentCliUpdateAgent[]
  channelLags: T[]
}> {
  const mentionsBoth =
    (updates.some((update) => update.agent === 'opencode') &&
      updates.some((update) => update.agent === 'opencode2')) ||
    (current.includes('opencode') && current.includes('opencode2')) ||
    (channelLags.some((lag) => lag.agent === 'opencode') &&
      channelLags.some((lag) => lag.agent === 'opencode2'))
  if (!mentionsBoth) {
    return { updates: [...updates], current: [...current], channelLags: [...channelLags] }
  }
  const [opencode, opencode2] = await Promise.all([
    findOwnAgentCli('opencode', settings).catch(() => null),
    findOwnAgentCli('opencode2', settings).catch(() => null)
  ])
  if (!opencode || !opencode2) {
    return { updates: [...updates], current: [...current], channelLags: [...channelLags] }
  }
  const sameInstall =
    sameRealPath(opencode.realPath, opencode2.realPath) ||
    (await openCodePathsShareInstall(opencode.program, opencode2.program))
  if (!sameInstall) {
    return { updates: [...updates], current: [...current], channelLags: [...channelLags] }
  }
  return {
    updates: updates.filter((update) => update.agent !== 'opencode'),
    current: current.filter((agent) => agent !== 'opencode'),
    channelLags: channelLags.filter((lag) => lag.agent !== 'opencode')
  }
}

export async function dedupeOpenCodeUpdateCheck(
  settings: AgentCliUpdateSettings,
  reads: readonly AgentCliCheck[],
  agents: readonly AgentCliUpdateAgent[],
  runs: ReadonlyMap<AgentCliUpdateAgent, unknown>
): Promise<{
  updates: AgentCliUpdate[]
  current: AgentCliUpdateAgent[]
  channelLags: NonNullable<NonNullable<AgentCliCheck>['channelLag']>[]
}> {
  return dedupeSameInstallOpenCodeUpdates(
    settings,
    reads.flatMap((read) => (read?.update ? [read.update] : [])),
    agents.filter((agent, index) => reads[index]?.current === true && !runs.has(agent)),
    reads.flatMap((read) => (read?.channelLag ? [read.channelLag] : []))
  )
}
