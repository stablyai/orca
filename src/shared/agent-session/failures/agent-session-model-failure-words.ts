import type { AgentSessionFailureFact } from './agent-session-failure'
import type { AgentSessionCliTooOld } from './agent-session-failure-details'
import type { AgentSessionFailureSay } from './agent-session-failure-copy'
import type {
  AgentSessionFailureSurface,
  AgentSessionFailureWordsContext
} from './agent-session-failure-words'
import { agent } from './agent-session-attachment-failure-words'
import { compareAppVersions } from '../../app-lifecycle/identity/app-version'
import type { AgentCliUpdateHost } from '../../agent-launch/installation/agent-cli-update-runs'

export type OwnCliTooOld = AgentSessionCliTooOld & {
  agent: NonNullable<AgentSessionCliTooOld['agent']>
}

export function ownCliTooOld(fact: AgentSessionFailureFact | undefined): OwnCliTooOld | null {
  const tooOld = fact?.cliTooOld
  return tooOld?.agent ? { ...tooOld, agent: tooOld.agent } : null
}

/** Which sentence the card says, and what fills it. */
export function modelCliTooOldWords(
  { model, agent, minVersion }: OwnCliTooOld,
  settled?: 'updated' | 'updatedNewChat'
) {
  return {
    copy: settled ?? (minVersion ? ('requiresVersion' as const) : ('requiresNewer' as const)),
    values: {
      model,
      cli: agent === 'claude' ? 'Claude Code' : 'Codex CLI',
      minVersion: minVersion ?? ''
    }
  }
}

/** Whether the installed CLI can run the model now, and whether Orca can update it until it can. */
export function modelCliUpdateState(
  { agent, minVersion }: OwnCliTooOld,
  host: Pick<AgentCliUpdateHost, 'updates' | 'channelLags' | 'runs' | 'updated'> | undefined
): { updated: boolean; offered: boolean; blocked?: string } {
  const update = host?.updates.find((entry) => entry.agent === agent)
  const installed = (update ?? host?.channelLags?.find((entry) => entry.agent === agent))
    ?.installedVersion
  const reaches = (version: string) => !minVersion || compareAppVersions(version, minVersion) >= 0
  const updated = installed && minVersion ? reaches(installed) : host?.updated?.[agent] === true
  return {
    updated,
    offered:
      !updated &&
      (host?.runs[agent] !== undefined ||
        (update?.runnable === true && reaches(update.latestVersion))),
    ...(!updated && update && !update.runnable && update.message ? { blocked: update.message } : {})
  }
}

export function modelUnavailableSentence(
  context: AgentSessionFailureWordsContext,
  fact: AgentSessionFailureFact,
  _surface: AgentSessionFailureSurface,
  say: AgentSessionFailureSay
): string {
  // The host's English, which a client without the card prints; the card has its own translations.
  const own = ownCliTooOld(fact)
  if (own) {
    const { model, cli, minVersion } = modelCliTooOldWords(own).values
    return minVersion
      ? `${model} requires ${cli} ${minVersion} or later.`
      : `${model} requires a newer ${cli}.`
  }
  const words = {
    ...agent(say, context),
    detail: fact.cliTooOld?.model ?? fact.detail?.text ?? say('selectedModel')
  }
  return fact.agentUpdate
    ? say('modelUnavailableUpdate', { ...words, minimumVersion: fact.agentUpdate })
    : say('modelUnavailable', words)
}
