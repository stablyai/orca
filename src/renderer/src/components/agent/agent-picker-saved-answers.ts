import { useEffect, useState } from 'react'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { joinHostModelListingWait } from '#shared/agent-session/options/model-catalog/host-model-listing-waits'
import { optionCatalogAgent } from '#shared/agent-session/options/option-catalog-agent'
import type { AgentSessionModelCatalogResult } from '#shared/agent-session/agent-session-wire'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { AgentPickerEntry } from '#shared/agent-launch/picker/agent-launch-picker'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { structuredAgentSessionHostKey } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import {
  hostModelCatalogAgentGeneration,
  readHostModelCatalogSnapshot,
  recordHostModelCatalogSnapshot,
  subscribeHostModelCatalogForgotten
} from '@/runtime/native-chat/model-catalogs/host-model-catalog-snapshots'

type Agent = AgentPickerEntry['agent']

// Model lists live in the host snapshots; only why an agent listed none is kept here.
const unavailable = new Map<string, AgentSessionModelCatalogResult>()
const hostPrefix = (hostKey: string, agent?: string): string =>
  `${hostKey}\u0000${agent === undefined ? '' : `${agent}\u0000`}`
subscribeHostModelCatalogForgotten((hostKey, agents) => {
  const prefixes = agents?.map((agent) => hostPrefix(hostKey, agent)) ?? [hostPrefix(hostKey)]
  for (const key of unavailable.keys()) {
    if (prefixes.some((prefix) => key.startsWith(prefix))) {
      unavailable.delete(key)
    }
  }
})

const answerKey = (target: RuntimeClientTarget, agent: string, worktree?: string): string =>
  `${hostPrefix(structuredAgentSessionHostKey(target), agent)}${worktree ?? ''}`

/** Keeps a settled answer, so the next opening starts from it. */
export function rememberAgentPickerAnswer(
  target: RuntimeClientTarget,
  agent: Agent,
  worktree: string | undefined,
  answer: AgentSessionModelCatalogResult
): void {
  if (answer.listingInProgress || answer.waitExpired) {
    return
  }
  const listed = optionCatalogAgent(agent)
  const key = answerKey(target, listed, worktree)
  if (answer.unavailable) {
    unavailable.set(key, answer)
  } else {
    unavailable.delete(key)
  }
  // `''` is a new chat that named no workspace, unlike a session-less read's null.
  recordHostModelCatalogSnapshot(target, listed, worktree ?? '', answer)
}

/** What this host last answered for a new chat there; undefined before it has. */
export function savedAgentPickerAnswer(
  target: RuntimeClientTarget,
  agent: Agent,
  worktree: string | undefined
): AgentSessionModelCatalogResult | undefined {
  const listed = optionCatalogAgent(agent)
  return (
    readHostModelCatalogSnapshot(target, listed, {
      newLaunch: true,
      seedsModel: true,
      ...(worktree ? { worktree } : {})
    }) ?? unavailable.get(answerKey(target, listed, worktree))
  )
}

/** The entries with what their host last answered in place of an empty list. */
export function withSavedAgentPickerAnswers(
  entries: AgentPickerEntry[],
  executionHostId: string | undefined,
  worktree: string | undefined
): AgentPickerEntry[] {
  const target = structuredAgentSessionTargetForHost(executionHostId)
  return entries.map((entry) => {
    const saved =
      target && entry.catalogRead !== 'unsupported'
        ? savedAgentPickerAnswer(target, entry.agent, worktree)
        : undefined
    // Shown while it is read again, so nothing yet treats it as the final word.
    return saved ? { ...entry, catalog: saved, catalogRead: 'pending' as const } : entry
  })
}

const asking = new Set<string>()

/** Reads the lists the host has saved, before the menu opens. The host starts no agent for it. */
function prefetchSavedAgentPickerAnswers(
  target: RuntimeClientTarget,
  worktree: string | undefined,
  agents: readonly Agent[]
): void {
  for (const agent of new Set(agents.map(optionCatalogAgent))) {
    const key = answerKey(target, agent, worktree)
    if (asking.has(key) || savedAgentPickerAnswer(target, agent, worktree)) {
      continue
    }
    asking.add(key)
    const generation = hostModelCatalogAgentGeneration(target, agent)
    callStructuredAgentSession(target, 'agentSession.modelCatalog', {
      agent,
      savedOnly: true,
      ...(worktree ? { worktree } : {})
    })
      .then((answer) => {
        // Nothing saved proves nothing, an account change since makes it another account's, and the
        // menu's own read may have answered first.
        if (
          (answer.origin !== 'unknown' || answer.unavailable) &&
          !savedAgentPickerAnswer(target, agent, worktree) &&
          hostModelCatalogAgentGeneration(target, agent) === generation
        ) {
          rememberAgentPickerAnswer(target, agent, worktree, answer)
        }
      })
      .catch(() => undefined)
      .finally(() => asking.delete(key))
  }
}

/** Has the saved lists ready before a menu that shows every agent opens. */
export function useSavedAgentPickerAnswers(
  enabled: boolean,
  executionHostId: string | undefined,
  worktree: string | undefined,
  agents: readonly Agent[]
): void {
  const wanted = agents.join(' ')
  useEffect(() => {
    const target = enabled && wanted ? structuredAgentSessionTargetForHost(executionHostId) : null
    if (target) {
      prefetchSavedAgentPickerAnswers(target, worktree, wanted.split(' ').filter(isTuiAgent))
    }
  }, [enabled, executionHostId, worktree, wanted])
}

/** Has the host list one agent's models while its menu is closed, and again once that list is dropped. */
export function useListedAgentPickerAnswer(
  agent: Agent | undefined,
  executionHostId: string | undefined,
  worktree: string | undefined
): void {
  const [drops, setDrops] = useState(0)
  useEffect(() => {
    const target = agent && structuredAgentSessionTargetForHost(executionHostId)
    if (!target) {
      return
    }
    const listed = optionCatalogAgent(agent)
    const hostKey = structuredAgentSessionHostKey(target)
    const generation = hostModelCatalogAgentGeneration(target, listed)
    const leave = joinHostModelListingWait(
      `picker\u0000${answerKey(target, listed, worktree)}\u0000${generation}`,
      async () => {
        const params = { agent: listed, ...(worktree ? { worktree } : {}) }
        const answer = await callStructuredAgentSession(target, 'agentSession.modelCatalog', params)
        // Old hosts refuse waitForListing, so wait only once the host says a listing is running.
        return answer.listingInProgress
          ? callStructuredAgentSession(target, 'agentSession.modelCatalog', {
              ...params,
              waitForListing: true
            })
          : answer
      },
      (answer) => {
        // An account change since makes it another account's.
        if (answer && hostModelCatalogAgentGeneration(target, listed) === generation) {
          rememberAgentPickerAnswer(target, agent, worktree, answer)
        }
      }
    )
    const unsubscribe = subscribeHostModelCatalogForgotten((key, agents) => {
      if (key === hostKey && (!agents || agents.includes(listed))) {
        setDrops((count) => count + 1)
      }
    })
    return () => {
      leave()
      unsubscribe()
    }
  }, [agent, executionHostId, worktree, drops])
}
