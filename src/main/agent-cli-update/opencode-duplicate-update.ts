import type {
  AgentCliUpdate,
  AgentCliUpdateAgent
} from '../../shared/agent-launch/installation/agent-cli-update'
import {
  invalidateOpenCodeDuplicateCache,
  isMultiToolShimLauncher,
  openCodePathsShareInstall
} from '../preflight/opencode-duplicate-install'
import { homebrewOwner } from './agent-cli-homebrew-install'
import { findOwnAgentCli, type AgentCliUpdateSettings } from './agent-cli-own-install'
import type { AgentCliCheck } from './agent-cli-channel-lag'

function sameRealPath(left: string, right: string): boolean {
  if (isMultiToolShimLauncher(left) || isMultiToolShimLauncher(right)) {
    return false
  }
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}

function isHomebrewOpenCodeFormula(realPath: string): boolean {
  const owner = homebrewOwner(realPath)
  return owner !== null && !owner.cask && owner.keg === 'opencode'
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
  const hasAgent = (agent: 'opencode' | 'opencode2') =>
    updates.some((update) => update.agent === agent) ||
    current.includes(agent) ||
    channelLags.some((lag) => lag.agent === agent)
  if (!hasAgent('opencode') || !hasAgent('opencode2')) {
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
  // Homebrew Core's `opencode` formula uses Homebrew's release feed on `opencode` (not `opencode2`),
  // so keep `opencode` for Homebrew formula installs to avoid npm/Homebrew feed drift.
  const drop: 'opencode' | 'opencode2' = isHomebrewOpenCodeFormula(opencode.realPath)
    ? 'opencode2'
    : 'opencode'
  // Keep both IDs in `current` so clients can settle/clear any prior failed run by exact agent ID.
  // Only user-facing update prompts and channel-lag warnings are deduplicated.
  return {
    updates: updates.filter((update) => update.agent !== drop),
    current: [...current],
    channelLags: channelLags.filter((lag) => lag.agent !== drop)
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
  channelLags?: NonNullable<NonNullable<AgentCliCheck>['channelLag']>[]
}> {
  const updates = reads.flatMap((read) => (read?.update ? [read.update] : []))
  const current = agents.filter(
    (agent, index) => reads[index]?.current === true && !runs.has(agent)
  )
  const channelLags = reads.flatMap((read) => (read?.channelLag ? [read.channelLag] : []))
  if (runs.has('opencode') || runs.has('opencode2')) {
    return { updates, current, ...(channelLags.length > 0 ? { channelLags } : {}) }
  }
  const deduped = await dedupeSameInstallOpenCodeUpdates(settings, updates, current, channelLags)
  return {
    updates: deduped.updates,
    // Re-filter active runs after the async dedupe probe so a run started during the await is not reported current.
    current: deduped.current.filter((agent) => !runs.has(agent)),
    ...(deduped.channelLags.length > 0 ? { channelLags: deduped.channelLags } : {})
  }
}

export function invalidateOpenCodeDuplicateAfterUpdate(agent: AgentCliUpdateAgent): void {
  if (agent === 'opencode' || agent === 'opencode2') {
    invalidateOpenCodeDuplicateCache()
  }
}
