import { useCallback, useMemo, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type {
  DiscoveredSkill,
  SkillDiscoverySource
} from '../../../../../../src/shared/skills/discovery/skills'
import type { NativeChatSkillDiscoverySnapshot } from '../../../../../../src/shared/native-chat/input/composer/native-chat-picker-items'
import { isNativeChatSkillForAgent } from '../../../../../../src/shared/native-chat/input/commands/native-chat-skill-visibility'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { defineHostQuery, useHostQuery } from '../../../../query/host-query'
import { hostQueryKey } from '../../../../query/host-query-key'
import { useWorkspaceExecutionHost } from '../../../../navigation/workspace-execution-host'
import { nativeChatSkillDiscoveryRead } from './mobile-native-chat-skill-operations'
import type { SkillDiscoveryReply } from './mobile-native-chat-skill-reply-schema'

const NO_SKILLS: NativeChatSkillDiscoverySnapshot = { status: 'ready', skills: [] }

type SkillDiscoveryInput = {
  compact: boolean
  agent: string | null
}

type CachedSkillScan = {
  skills: readonly DiscoveredSkill[]
  sources: SkillDiscoverySource[]
  /** True when the host already filtered rows with `isNativeChatSkillForAgent`. */
  hostFiltered: boolean
  snapshotId?: string
}

function normalizeReply(
  reply: Exclude<SkillDiscoveryReply, { kind: 'unchanged' }>
): CachedSkillScan {
  if (reply.kind === 'compact') {
    return {
      hostFiltered: true,
      ...(reply.snapshotId ? { snapshotId: reply.snapshotId } : {}),
      sources: [],
      skills: reply.skills.map((skill) => ({
        id: skill.skillFilePath,
        name: skill.name,
        description: skill.description,
        providers: [],
        sourceKind: skill.sourceKind,
        sourceLabel: '',
        ...(skill.pluginName ? { pluginName: skill.pluginName } : {}),
        rootPath: '',
        directoryPath: skill.directoryPath ?? '',
        skillFilePath: skill.skillFilePath,
        installed: true,
        updatedAt: null
      }))
    }
  }
  return {
    hostFiltered: false,
    skills: reply.skills,
    sources: reply.sources
  }
}

// A workspace's last scan, so a reopened composer's menus list its skills at once.
const skillDiscoveryQuery = defineHostQuery<SkillDiscoveryInput, CachedSkillScan>({
  family: 'skills.discover',
  fetch: async (client, target, input, previous) => {
    const useCompact = input.compact && Boolean(input.agent)
    const params = useCompact
      ? {
          worktreeId: target.worktree ?? '',
          agent: input.agent ?? undefined,
          compact: true,
          afterSnapshotId: previous?.snapshotId ?? null
        }
      : { worktreeId: target.worktree ?? '' }
    const read = nativeChatSkillDiscoveryRead.interpret(
      await nativeChatSkillDiscoveryRead.request(client, params)
    )
    if (!read.accepted) {
      throw new Error('Skill scan unavailable')
    }
    if (read.value.kind === 'unchanged') {
      if (previous) {
        return { ...previous, snapshotId: read.value.snapshotId }
      }
      // Recover with a full compact read if cache was cleared while in flight.
      const fullRead = nativeChatSkillDiscoveryRead.interpret(
        await nativeChatSkillDiscoveryRead.request(client, {
          ...params,
          afterSnapshotId: null
        })
      )
      if (!fullRead.accepted || fullRead.value.kind === 'unchanged') {
        throw new Error('Skill scan unavailable')
      }
      return normalizeReply(fullRead.value)
    }
    return normalizeReply(read.value)
  },
  staleTime: 60_000
})

/** The host scans the workspace named by id (desktop sends the pane's folder); hosts without that scan list none. */
export function useMobileNativeChatSkills(args: {
  hostId: string
  client: RpcClient | null
  worktreeId: string
  agent: string | null
  supported: boolean
  compactSupported?: boolean
}): { nativeChatSkills: NativeChatSkillDiscoverySnapshot; loadNativeChatSkills: () => void } {
  const { hostId, client, worktreeId, agent, supported, compactSupported = false } = args
  const exec = useWorkspaceExecutionHost() ?? 'local'
  const queryClient = useQueryClient()
  // The scan runs once a menu asks for it; a scan this document already holds shows at once.
  const [demanded, setDemanded] = useState(false)
  // A host that stops supporting the scan (a reconnect re-probes it) rescans on the next demand, not on its return.
  if (!supported && demanded) {
    setDemanded(false)
  }
  const queryInput = useMemo<SkillDiscoveryInput>(
    () => (compactSupported && agent ? { compact: true, agent } : { compact: false, agent: null }),
    [agent, compactSupported]
  )
  const scan = useHostQuery(
    skillDiscoveryQuery,
    { hostId, client },
    { exec, worktree: worktreeId },
    queryInput,
    { enabled: supported && demanded }
  )
  const scanKey = useMemo(
    () =>
      hostQueryKey(hostId, skillDiscoveryQuery.family, { exec, worktree: worktreeId }, queryInput),
    [exec, hostId, queryInput, worktreeId]
  )

  // Reads the scan's state from the client, so a settled failure cannot recreate the loader and refire the menu's request.
  const loadNativeChatSkills = useCallback(() => {
    if (!client || !supported) {
      return
    }
    // The first demand enables the query, which fetches a missing or failed scan by itself.
    setDemanded(true)
    // The phone has no Retry button, so the next menu opening retries a failed scan; a still-disabled query is skipped.
    const state = queryClient.getQueryState(scanKey)
    if (state?.status === 'error' && state.data === undefined && state.fetchStatus === 'idle') {
      void queryClient.refetchQueries({ queryKey: scanKey, exact: true })
    }
  }, [client, queryClient, scanKey, supported])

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
      skills: data.hostFiltered
        ? data.skills
        : data.skills.filter((skill) => isNativeChatSkillForAgent(agent, skill, data))
    }
  }, [agent, data, demanded, isError, supported])

  return { nativeChatSkills, loadNativeChatSkills }
}
