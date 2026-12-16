import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import { runtimeStatusSubscriptionsFor } from '../runtime-status/views/runtime-status-subscriptions'
import {
  AGENT_CLI_VERSIONS_RUNTIME_CAPABILITY,
  type AgentCliVersionsResult
} from '../../../../../shared/agent-launch/installation/agent-cli-update'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { lastVerifiedRuntimeStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'

/** Which runtime of a host to read: a WSL distro (`{}` is the default one), the host itself (null), or, when absent, the host's own default. */
export type AgentCliVersionWsl = { distro?: string } | null | undefined

export type AgentCliVersionsRequest = {
  target: RuntimeClientTarget
  wsl?: AgentCliVersionWsl
  agents: readonly string[]
  /** Runs every --version again on the host, as Refresh does. */
  fresh?: boolean
  /** Hides these agents' versions until the answer, e.g. after their Command changed. */
  clear?: boolean
}

const CHECK_TIMEOUT_MS = 60_000

/** A stable string for `wsl`, so selectors and keys compare it by value. */
export function encodeAgentCliVersionWsl(wsl: AgentCliVersionWsl): string {
  return wsl === undefined ? '' : wsl === null ? 'native' : `wsl:${wsl.distro ?? ''}`
}

export function decodeAgentCliVersionWsl(encoded: string): AgentCliVersionWsl {
  if (!encoded.startsWith('wsl:')) {
    return encoded === 'native' ? null : undefined
  }
  const distro = encoded.slice(4)
  return distro ? { distro } : {}
}

export function agentCliVersionScopeKey(
  target: RuntimeClientTarget,
  wsl: AgentCliVersionWsl
): string {
  const host = target.kind === 'local' ? '' : target.environmentId
  return `${host}\u0000${encodeAgentCliVersionWsl(wsl)}`
}

/** One agent's answer: its CLI's version (null when it gave none), and whether the host found a CLI of its own at all. */
export type AgentCliVersionRead = { version: string | null; cliFound: boolean }

export type AgentCliVersionsSlice = {
  /** Each agent's answer by `agentCliVersionScopeKey`; absent until the host answers. */
  agentCliVersions: Record<string, Readonly<Record<string, AgentCliVersionRead>>>
  /** Asks the host for these agents' versions and replaces theirs in the scope's record. */
  readAgentCliVersions: (request: AgentCliVersionsRequest) => Promise<void>
}

export const createAgentCliVersionsSlice: StateCreator<AppState, [], [], AgentCliVersionsSlice> = (
  set,
  _get,
  store
) => {
  // Asks still out; the same ask joins one rather than starting another.
  const asking = new Map<string, Promise<void>>()
  // Per scope and agent, the newest ask; an older answer arriving later must not replace it.
  const latest = new Map<string, number>()
  let seq = 0
  const hostAnswers = (target: RuntimeClientTarget): boolean =>
    target.kind === 'local' ||
    lastVerifiedRuntimeStatus(
      runtimeStatusSubscriptionsFor(store).readStatuses().get(target.environmentId)
    )?.capabilities?.includes(AGENT_CLI_VERSIONS_RUNTIME_CAPABILITY) === true
  return {
    agentCliVersions: {},
    readAgentCliVersions: ({ target, wsl, agents, fresh = false, clear = false }) => {
      const requested = [...new Set(agents)].sort()
      if (requested.length === 0 || !hostAnswers(target)) {
        return Promise.resolve()
      }
      const scope = agentCliVersionScopeKey(target, wsl)
      const askKey = `${scope}\u0000${requested.join(' ')}`
      const pending = asking.get(askKey)
      // A fresh or clearing ask follows a change, so it never joins an ask made before it.
      if (!fresh && !clear && pending) {
        return pending
      }
      const mine = ++seq
      requested.forEach((agent) => latest.set(`${scope}\u0000${agent}`, mine))
      const write = (readOf: (agent: string) => AgentCliVersionRead | undefined): void => {
        const answered = requested.filter((agent) => latest.get(`${scope}\u0000${agent}`) === mine)
        if (answered.length === 0) {
          return
        }
        set((state) => {
          const before = state.agentCliVersions[scope] ?? {}
          const next: Record<string, AgentCliVersionRead> = { ...before }
          for (const agent of answered) {
            const read = readOf(agent)
            if (!read) {
              delete next[agent]
            } else if (
              before[agent]?.version !== read.version ||
              before[agent]?.cliFound !== read.cliFound
            ) {
              next[agent] = read
            }
          }
          const same =
            Object.keys(next).length === Object.keys(before).length &&
            Object.entries(next).every(([agent, read]) => before[agent] === read)
          return same ? state : { agentCliVersions: { ...state.agentCliVersions, [scope]: next } }
        })
      }
      if (clear) {
        write(() => undefined)
      }
      const read = callRuntimeRpc<AgentCliVersionsResult>(
        target,
        'agentCliUpdate.versions',
        {
          agents: requested,
          ...(fresh ? { fresh: true } : {}),
          ...(wsl !== undefined ? { wsl } : {})
        },
        { timeoutMs: CHECK_TIMEOUT_MS }
      )
        .then(({ versions, missing }) =>
          write((agent) => ({
            version: versions[agent] ?? null,
            cliFound: !missing?.includes(agent)
          }))
        )
        .catch((error: unknown) => {
          // An unanswered ask says nothing about the CLI, so its last version is not kept up.
          write(() => undefined)
          console.warn('[agent-cli-version] read failed:', error)
        })
        .finally(() => {
          if (asking.get(askKey) === read) {
            asking.delete(askKey)
          }
        })
      asking.set(askKey, read)
      return read
    }
  }
}
