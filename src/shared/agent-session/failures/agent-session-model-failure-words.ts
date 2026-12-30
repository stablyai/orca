import type { AgentSessionFailureFact } from './agent-session-failure'
import type { AgentSessionCliTooOld } from './agent-session-failure-details'
import type { AgentSessionFailureSay } from './agent-session-failure-copy'
import type {
  AgentSessionFailureSurface,
  AgentSessionFailureWordsContext
} from './agent-session-failure-words'
import { agent } from './agent-session-attachment-failure-words'
import { compareAppVersions } from '../../app-lifecycle/identity/app-version'
import type { AgentCliUpdate } from '../../agent-launch/installation/agent-cli-update'
import type { AgentCliUpdateRun } from '../../agent-launch/installation/agent-cli-update-runs'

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
  {
    updated = false,
    backgroundWork = false,
    goesOn
  }: {
    updated?: boolean
    backgroundWork?: boolean
    /** The host carries the refused request on; what it refused decides what the person does. */
    goesOn?: 'turn' | 'unsent'
  } = {}
) {
  const needs = minVersion ? ('requiresVersion' as const) : ('requiresNewer' as const)
  // Only an idle Codex is replaced by the updated one before the next message.
  const settled = goesOn
    ? goesOn === 'turn' && !backgroundWork
      ? ('updatedSendMessage' as const)
      : ('updatedOnly' as const)
    : agent === 'codex' && !backgroundWork
      ? ('updated' as const)
      : ('updatedNewChat' as const)
  return {
    copy: updated ? settled : needs,
    values: {
      model,
      cli: agent === 'claude' ? 'Claude Code' : 'Codex CLI',
      minVersion: minVersion ?? ''
    }
  }
}

/** What the refused program's own versions say: an update that runs the model landed, or is on offer. */
export function modelCliUpdateState(
  { minVersion, cliVersion }: OwnCliTooOld,
  host: {
    update: AgentCliUpdate | null
    installedVersion?: string | null
    run: AgentCliUpdateRun | null
  }
): { updated: boolean; update: AgentCliUpdate | null; run: AgentCliUpdateRun | null } {
  const runsModel = (version: string): boolean =>
    minVersion
      ? compareAppVersions(version, minVersion) >= 0
      : cliVersion !== undefined && compareAppVersions(version, cliVersion) > 0
  const { installedVersion } = host
  const updated = !!installedVersion && runsModel(installedVersion)
  const update =
    !updated && host.update && runsModel(host.update.latestVersion) ? host.update : null
  // A failure to reach any other release is not about this offer.
  const about = host.run?.phase !== 'failed' || host.run.latestVersion === update?.latestVersion
  const run = update && about ? host.run : null
  return { updated, update, run }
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
