import type {
  AgentCliChannelLag,
  AgentCliUpdate,
  AgentCliUpdateAgent
} from '#shared/agent-launch/installation/agent-cli-update'
import { compareAppVersions } from '#shared/app-lifecycle/identity/app-version'
import { latestAgentCliRelease } from './agent-cli-latest-release'
import {
  readSplitModelsNeedingCliUpdate,
  type AgentCliModelRequirementList
} from './agent-cli-model-requirements'
import type { OwnAgentCli } from './agent-cli-own-install'
import { claudeHomebrewCask } from './agent-cli-update-agents'

const CLAUDE_HOMEBREW_LATEST_SWITCH =
  'brew uninstall --cask claude-code && brew install --cask claude-code@latest'

export type AgentCliCheck = {
  update: AgentCliUpdate | null
  current: boolean
  version: string
  channelLag: AgentCliChannelLag | null
} | null

/** Builds a check entry for both `behind` and `current` CLIs, attaching channel lag when models exceed `latest`. */
export async function buildAgentCliCheck(
  agent: AgentCliUpdateAgent,
  cli: OwnAgentCli,
  version: string,
  latest: string,
  behind: boolean,
  buildUpdate: (models: AgentCliUpdate['models']) => AgentCliUpdate,
  list?: AgentCliModelRequirementList
): Promise<NonNullable<AgentCliCheck>> {
  const { reachable, channelLagged } = await readSplitModelsNeedingCliUpdate(
    agent,
    version,
    latest,
    list
  )
  const latestCask =
    channelLagged.length > 0 &&
    agent === 'claude' &&
    claudeHomebrewCask(cli.realPath) === 'claude-code'
      ? await latestAgentCliRelease({ kind: 'homebrew-cask', cask: 'claude-code@latest' })
      : null
  const switchCommand =
    latestCask && channelLagged.every((m) => compareAppVersions(latestCask, m.minVersion) >= 0)
      ? CLAUDE_HOMEBREW_LATEST_SWITCH
      : undefined
  const channelLag: AgentCliChannelLag | null = channelLagged.length
    ? {
        agent,
        installedVersion: version,
        channelLatestVersion: latest,
        models: channelLagged,
        ...(switchCommand ? { switchCommand } : {})
      }
    : null
  return behind
    ? {
        update: buildUpdate(reachable.length ? reachable : undefined),
        current: false,
        version,
        channelLag
      }
    : { update: null, current: true, version, channelLag }
}
