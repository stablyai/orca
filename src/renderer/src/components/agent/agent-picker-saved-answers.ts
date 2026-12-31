import { useEffect, useEffectEvent, useState } from 'react'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { isValidCustomAcpAgentId } from '#shared/acp/custom-acp-agent-id'
import { joinHostModelListingWait } from '#shared/agent-session/options/model-catalog/host-model-listing-waits'
import { optionCatalogAgent } from '#shared/agent-session/options/option-catalog-agent'
import type { AgentSessionModelCatalogResult } from '#shared/agent-session/agent-session-wire'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { AgentPickerEntry } from '#shared/agent-launch/picker/agent-launch-picker'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { structuredAgentSessionHostKey } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import {
  hostModelCatalogAgentAnswerRevision,
  hostModelCatalogAgentGeneration,
  readHostModelCatalogSnapshot,
  recordHostModelCatalogSnapshot,
  subscribeHostModelCatalogForgotten,
  subscribeHostModelCatalogListed
} from '@/runtime/native-chat/model-catalogs/host-model-catalog-snapshots'

// Model lists live in the host snapshots; only why an agent listed none is kept here.
const unavailable = new Map<string, AgentSessionModelCatalogResult>()
// Bounded by active saved-only prefetches; each entry carries its own request identity.
const asking = new Map<string, symbol>()
const hostPrefix = (hostKey: string, agent?: string): string =>
  `${hostKey}\u0000${agent === undefined ? '' : `${agent}\u0000`}`
subscribeHostModelCatalogForgotten((hostKey, agents) => {
  const prefixes = agents?.map((agent) => hostPrefix(hostKey, agent)) ?? [hostPrefix(hostKey)]
  const matches = (key: string): boolean => prefixes.some((prefix) => key.startsWith(prefix))
  for (const key of unavailable.keys()) {
    if (matches(key)) {
      unavailable.delete(key)
    }
  }
  for (const key of asking.keys()) {
    if (matches(key)) {
      asking.delete(key)
    }
  }
})
// A chat's listed answer for the same workspace is newer than any failure the picker kept.
subscribeHostModelCatalogListed((hostKey, agent, worktree) => {
  unavailable.delete(`${hostPrefix(hostKey, agent)}${worktree}`)
})

const answerKey = (target: RuntimeClientTarget, agent: string, worktree?: string): string =>
  `${hostPrefix(structuredAgentSessionHostKey(target), agent)}${worktree ?? ''}`

/** Keeps a settled answer, so the next opening starts from it. */
export function rememberAgentPickerAnswer(
  target: RuntimeClientTarget,
  agent: string,
  worktree: string | undefined,
  answer: AgentSessionModelCatalogResult
): void {
  if (answer.listingInProgress || answer.waitExpired) {
    return
  }
  const listed = optionCatalogAgent(agent)
  const key = answerKey(target, listed, worktree)
  asking.delete(key)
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
  agent: string,
  worktree: string | undefined
): AgentSessionModelCatalogResult | undefined {
  const listed = optionCatalogAgent(agent)
  return (
    unavailable.get(answerKey(target, listed, worktree)) ??
    readHostModelCatalogSnapshot(target, listed, {
      newLaunch: true,
      seedsModel: true,
      ...(worktree ? { worktree } : {})
    })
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

/** Reads the lists the host has saved, before the menu opens. The host starts no agent for it. */
export function prefetchSavedAgentPickerAnswers(
  target: RuntimeClientTarget,
  worktree: string | undefined,
  agents: readonly string[]
): void {
  for (const agent of new Set(agents.map(optionCatalogAgent))) {
    const key = answerKey(target, agent, worktree)
    if (asking.has(key) || savedAgentPickerAnswer(target, agent, worktree)) {
      continue
    }
    const token = Symbol()
    asking.set(key, token)
    const generation = hostModelCatalogAgentGeneration(target, agent)
    const answerRevision = hostModelCatalogAgentAnswerRevision(target, agent)
    callStructuredAgentSession(target, 'agentSession.modelCatalog', {
      agent,
      savedOnly: true,
      ...(worktree ? { worktree } : {})
    })
      .then((answer) => {
        // Nothing saved proves nothing, an account change since makes it another account's, and the
        // menu's own read or a newer workspace answer may have arrived first.
        if (
          asking.get(key) === token &&
          (answer.origin !== 'unknown' || answer.unavailable) &&
          !savedAgentPickerAnswer(target, agent, worktree) &&
          hostModelCatalogAgentGeneration(target, agent) === generation &&
          hostModelCatalogAgentAnswerRevision(target, agent) === answerRevision
        ) {
          rememberAgentPickerAnswer(target, agent, worktree, answer)
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (asking.get(key) === token) {
          asking.delete(key)
        }
      })
  }
}

/** Has the saved lists ready before a menu that shows every agent opens. */
export function useSavedAgentPickerAnswers(
  enabled: boolean,
  executionHostId: string | undefined,
  worktree: string | undefined,
  agents: readonly string[],
  generation = '',
  listed?: string
): void {
  const wanted = agents.join(' ')
  // Switching tabs lists that agent. It needn't re-read every other host miss.
  const listing = useEffectEvent(() => listed)
  useEffect(() => {
    const target = enabled && wanted ? structuredAgentSessionTargetForHost(executionHostId) : null
    if (target) {
      const skip = listing()
      prefetchSavedAgentPickerAnswers(
        target,
        worktree,
        wanted
          .split(' ')
          .filter(
            (agent) => agent !== skip && (isTuiAgent(agent) || isValidCustomAcpAgentId(agent))
          )
      )
    }
  }, [enabled, executionHostId, worktree, wanted, generation])
}

/** Has the host list one agent's models while its menu is closed, and again once that list is dropped. */
export function useListedAgentPickerAnswer(
  agent: string | undefined,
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
