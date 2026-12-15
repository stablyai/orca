import { optionCatalogAgent } from '../../../../../shared/agent-session/options/option-catalog-agent'
import type { AgentLaunchSettingsMutation } from '../../../../../shared/agent-launch/choices/agent-launch-settings'
import {
  subscribeHostAgentLaunchSettings,
  type AgentLaunchSettingsOwner
} from '../../agent-launch-settings/agent-launch-settings-transport'

const REVISION_MAP_CAP = 512
let nextPairedLaunchRevision = 0
const pairedLaunchRevisions = new Map<string, number>()
const watchers = new Set<(owner: AgentLaunchSettingsOwner, agent: string | undefined) => void>()
let stopShared: (() => void) | undefined

function setBoundedRevision(key: string, rev: number): void {
  pairedLaunchRevisions.delete(key)
  pairedLaunchRevisions.set(key, rev)
  if (pairedLaunchRevisions.size > REVISION_MAP_CAP) {
    pairedLaunchRevisions.delete(pairedLaunchRevisions.keys().next().value!)
  }
}

function pairedLaunchMutationAgent(
  mutation: AgentLaunchSettingsMutation | undefined
): string | undefined | null {
  if (!mutation) {
    return undefined
  }
  if (
    mutation.type === 'command' ||
    mutation.type === 'arguments' ||
    mutation.type === 'user-arguments' ||
    (mutation.type === 'launch-choices' && mutation.userArgs !== undefined) ||
    mutation.type === 'environment-set' ||
    mutation.type === 'environment-remove'
  ) {
    return optionCatalogAgent(mutation.agent)
  }
  return null
}

export function readPairedLaunchRevisions(
  environmentId: string,
  canonicalAgent?: string
): readonly number[] {
  return canonicalAgent
    ? [
        pairedLaunchRevisions.get(`${environmentId}\0*`) ?? 0,
        pairedLaunchRevisions.get(`${environmentId}\0${canonicalAgent}`) ?? 0
      ]
    : [pairedLaunchRevisions.get(environmentId) ?? 0]
}

/** Bumps paired launch revision once before notifying watchers so replacements get a new request key. */
export function subscribePairedLaunchInvalidations(
  environmentId: string,
  invalidate: (agents?: ReadonlySet<string>) => void
): () => void {
  const watcher = (owner: AgentLaunchSettingsOwner, agent: string | undefined) => {
    if (owner.environmentId === environmentId) {
      invalidate(agent === undefined ? undefined : new Set([agent]))
    }
  }
  watchers.add(watcher)
  if (!stopShared) {
    stopShared = subscribeHostAgentLaunchSettings((owner, mutation) => {
      const affected = pairedLaunchMutationAgent(mutation)
      if (affected === null) {
        return
      }
      const rev = ++nextPairedLaunchRevision
      setBoundedRevision(owner.environmentId, rev)
      setBoundedRevision(`${owner.environmentId}\0${affected ?? '*'}`, rev)
      for (const listener of Array.from(watchers)) {
        listener(owner, affected)
      }
    })
  }
  return () => {
    watchers.delete(watcher)
    if (watchers.size === 0) {
      stopShared?.()
      stopShared = undefined
    }
  }
}
