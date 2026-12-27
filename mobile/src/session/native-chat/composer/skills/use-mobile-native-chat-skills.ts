import { useCallback, useMemo, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type {
  DiscoveredSkill,
  SkillDiscoverySource
} from '../../../../../../src/shared/skills/discovery/skills'
import type { NativeChatSkillDiscoverySnapshot } from '../../../../../../src/shared/native-chat/input/composer/native-chat-picker-items'
import { isNativeChatSkillForAgent } from '../../../../../../src/shared/native-chat/input/commands/native-chat-skill-visibility'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { defineHostQuery, hostQueryOptions, useHostQuery } from '../../../../query/host-query'
import { hostQueryKey } from '../../../../query/host-query-key'
import { useWorkspaceExecutionHost } from '../../../../navigation/workspace-execution-host'
import { nativeChatSkillDiscoveryRead } from './mobile-native-chat-skill-operations'

const NO_SKILLS: NativeChatSkillDiscoverySnapshot = { status: 'ready', skills: [] }
const NO_INPUT = {}

type SkillDiscoveryInput = { agent?: string; compact?: true }

type CachedSkillDiscovery =
  | { filtered: true; snapshotId: string | null; skills: DiscoveredSkill[] }
  | {
      filtered: false
      snapshotId: null
      skills: DiscoveredSkill[]
      sources: SkillDiscoverySource[]
    }

async function readSkillDiscovery(
  client: RpcClient,
  worktreeId: string,
  input: SkillDiscoveryInput,
  previous: CachedSkillDiscovery | undefined
): Promise<CachedSkillDiscovery> {
  const held = input.compact && previous?.filtered && previous.snapshotId ? previous : undefined
  const params = input.compact
    ? {
        worktreeId,
        agent: input.agent,
        compact: true as const,
        afterSnapshotId: held?.snapshotId ?? null
      }
    : { worktreeId }
  const read = nativeChatSkillDiscoveryRead.interpret(
    await nativeChatSkillDiscoveryRead.request(client, params)
  )
  if (!read.accepted) {
    throw new Error('Skill scan unavailable')
  }
  const { value } = read
  if (value.kind === 'unchanged') {
    if (held && value.snapshotId === held.snapshotId) {
      return held
    }
    if (!held) {
      throw new Error('Skill scan unavailable')
    }
    // An unchanged reply for a token the cache no longer holds asks again once in full.
    return readSkillDiscovery(client, worktreeId, input, undefined)
  }
  if (value.kind === 'compact') {
    return { filtered: true, snapshotId: value.snapshotId, skills: value.skills }
  }
  return { filtered: false, snapshotId: null, skills: value.skills, sources: value.sources }
}

// A workspace's last scan, so a reopened composer's menus list its skills at once.
const skillDiscoveryQuery = defineHostQuery<SkillDiscoveryInput, CachedSkillDiscovery>({
  family: 'skills.discover',
  fetch: (client, target, input, previous) =>
    readSkillDiscovery(client, target.worktree ?? '', input, previous),
  staleTime: 60_000
})

type Skills = NativeChatSkillDiscoverySnapshot['skills']
/** Reads the scan, starting it when needed; it finishes even if the chat closes meanwhile. */
export type MobileNativeChatSkillScan = () => Promise<Skills>

const visibleSkills = (agent: string, scan: CachedSkillDiscovery): Skills =>
  scan.filtered
    ? scan.skills
    : scan.skills.filter((skill) => isNativeChatSkillForAgent(agent, skill, scan))

/** The host scans the workspace named by id (desktop sends the pane's folder); hosts without that scan list none. */
export function useMobileNativeChatSkills(args: {
  hostId: string
  client: RpcClient | null
  worktreeId: string
  agent: string | null
  /** Null until the host says. */
  supported: boolean | null
  compact?: boolean
}): {
  nativeChatSkills: NativeChatSkillDiscoverySnapshot
  loadNativeChatSkills: () => void
  /** Null until the host says whether it scans. */
  scanNativeChatSkills: MobileNativeChatSkillScan | null
} {
  const { hostId, client, worktreeId, agent, compact = false } = args
  const supported = args.supported === true
  const supportKnown = args.supported !== null
  const exec = useWorkspaceExecutionHost() ?? 'local'
  const queryClient = useQueryClient()
  const useCompact = compact && Boolean(agent)
  const demandScope = useCompact ? `${worktreeId}\0${agent}` : worktreeId
  // The scan runs once a menu asks for it; scoping demand avoids eager scans when switching agents in the same worktree.
  const [demandedScope, setDemandedScope] = useState<string | null>(null)
  // A host that stops supporting the scan (a reconnect re-probes it) rescans on the next demand, not on its return.
  if (!supported && demandedScope !== null) {
    setDemandedScope(null)
  }
  const demanded = supported && demandedScope === demandScope
  const scanInput = useMemo<SkillDiscoveryInput>(
    () => (useCompact ? { agent: agent!, compact: true } : NO_INPUT),
    [agent, useCompact]
  )
  const scan = useHostQuery(
    skillDiscoveryQuery,
    { hostId, client },
    { exec, worktree: worktreeId },
    scanInput,
    { enabled: supported && demanded && Boolean(agent) }
  )
  const scanKey = useMemo(
    () =>
      hostQueryKey(hostId, skillDiscoveryQuery.family, { exec, worktree: worktreeId }, scanInput),
    [exec, hostId, scanInput, worktreeId]
  )

  // Reads the scan's state from the client, so a settled failure cannot recreate the loader and refire the menu's request.
  const loadNativeChatSkills = useCallback(() => {
    if (!client || !supported || !agent) {
      return
    }
    // The first demand enables the query, which fetches a missing or failed scan by itself.
    setDemandedScope(demandScope)
    // The phone has no Retry button, so the next menu opening retries a failed scan; a still-disabled query is skipped.
    const state = queryClient.getQueryState(scanKey)
    if (state?.status === 'error' && state.data === undefined && state.fetchStatus === 'idle') {
      void queryClient.refetchQueries({ queryKey: scanKey, exact: true })
    }
  }, [agent, client, demandScope, queryClient, scanKey, supported])

  const { data, isError } = scan
  const nativeChatSkills = useMemo<NativeChatSkillDiscoverySnapshot>(() => {
    if (!agent || !supported) {
      return NO_SKILLS
    }
    if (!data) {
      return { status: !demanded ? 'idle' : isError ? 'error' : 'loading', skills: [] }
    }
    return {
      status: 'ready',
      skills: visibleSkills(agent, data)
    }
  }, [agent, data, demanded, isError, supported])

  const scanNativeChatSkills = useMemo<MobileNativeChatSkillScan | null>(() => {
    if (!client || !supportKnown) {
      return null
    }
    if (!agent || !supported) {
      return async () => []
    }
    const options = hostQueryOptions(
      skillDiscoveryQuery,
      client,
      hostId,
      { exec, worktree: worktreeId },
      scanInput
    )
    return async () =>
      visibleSkills(agent, await queryClient.fetchQuery({ ...options, staleTime: Infinity }))
  }, [agent, client, exec, hostId, queryClient, scanInput, supportKnown, supported, worktreeId])

  return { nativeChatSkills, loadNativeChatSkills, scanNativeChatSkills }
}
