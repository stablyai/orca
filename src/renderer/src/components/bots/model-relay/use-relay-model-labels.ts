import { useEffect, useState } from 'react'
import { botHostTarget } from '@/lib/bot-hosts'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { readModelMenuCatalog } from '@/runtime/native-chat/model-catalogs/model-menu-catalog-read'
import type { Bot, BotAgent } from '#shared/bot-types'
import type { ModelRelayOverride } from '#shared/bots/bot-model-relay-state'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { relayEffortText, relayModelLabel, type SlotView } from './bot-model-relay-view'

const NONE: ReadonlyMap<string, string> = new Map()

/** Display label for an out-of-chain composer override (e.g. `Antigravity · Orchestrator (Neon)`). */
export function relayOverrideDisplayText(
  override: ModelRelayOverride | undefined,
  labels?: ReadonlyMap<string, string>
): string | null {
  if (!override) {
    return null
  }
  const agent = structuredAgentLabel(override.agent)
  const model = relayModelLabel(override.agent, override.launch?.model, labels)
  const effort = relayEffortText(override.launch?.options?.effort)
  return [agent, model, effort].filter(Boolean).join(' · ')
}

/** The names the model menu gives the chosen models, by `agent:model`. */
export function useRelayModelLabels(
  bot: Pick<Bot, 'hostId' | 'folderWorkspaceId'>,
  slots: readonly SlotView[],
  enabled: boolean,
  extraAgent?: BotAgent
): ReadonlyMap<string, string> {
  const [answer, setAnswer] = useState<{ scope: string; labels: ReadonlyMap<string, string> }>()
  const target = botHostTarget(bot.hostId)
  const worktree = `id:${folderWorkspaceKey(bot.folderWorkspaceId)}`
  const agents = [
    ...new Set([
      ...slots.flatMap((slot) => (slot.launch?.model ? [slot.agent] : [])),
      ...(extraAgent ? [extraAgent] : [])
    ])
  ].sort()
  const scope = JSON.stringify([bot.hostId, worktree, agents])
  useEffect(() => {
    if (!enabled) {
      return
    }
    const controller = new AbortController()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: parses the agent list serialized into this scope above.
    const [, , wanted] = JSON.parse(scope) as [string, string, BotAgent[]]
    if (wanted.length === 0) {
      return
    }
    void Promise.all(
      wanted.map(async (agent) => {
        const catalog = await readModelMenuCatalog(
          { target, agent, worktree },
          true,
          controller.signal
        ).catch(() => undefined)
        return catalog && catalog.origin !== 'unknown'
          ? catalog.models.map((model) => [`${agent}:${model.id}`, model.label] as const)
          : []
      })
    ).then((rows) => {
      if (!controller.signal.aborted) {
        setAnswer({ scope, labels: new Map(rows.flat()) })
      }
    })
    return () => controller.abort()
  }, [enabled, scope, target, worktree])
  return answer?.scope === scope ? answer.labels : NONE
}
