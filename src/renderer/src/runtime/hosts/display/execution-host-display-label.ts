import {
  formatRelayedWslHostLabel,
  readRelayedWslHosts,
  relayedWslHostOf,
  relayedWslHostsSnapshot
} from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { relayedWslDirectCopies } from '../../../../../shared/remote-runtime/relay/relayed-wsl-direct-copies'
import { parseRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import {
  isUnresolvedOwnerHostId,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  resolveHostDisplayLabelIdentity,
  resolveHostDisplayLabelOverride
} from '../../../../../shared/execution-host/host-display-label-identity'
import { getManagedOrcadSshTargetId } from '../../../../../shared/execution-host/managed-orcad-execution-host'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { getTranslatedExecutionHostLabel } from '@/runtime/hosts/display/execution-host-label'
import type { Translate } from '@/i18n/use-translate'
import { translate } from '@/i18n/i18n'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { selectRuntimeAwareSshTargetLabel } from '@/store/slices/ssh/runtime-environment-ssh-selectors'
import type { AppState } from '@/store/types'
import { sharedBotHostFor } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { runtimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-host-status-entry'
import {
  runtimeEnvironmentById,
  runtimeEnvironmentByManagedSshTargetId
} from '@/runtime/hosts/runtime-environment-catalog-index'
import type { SharedBotHostView } from '../../../../../shared/bots/shared-bot-hosts'

export type ExecutionHostDisplayLabelState = Pick<
  AppState,
  | 'runtimeEnvironments'
  | 'runtimeStatusByEnvironmentId'
  | 'sshTargetLabels'
  | 'removedSshTargetLabels'
  | 'sshStateByEnvironment'
> & {
  settings: Pick<GlobalSettings, 'hostSettingOverrides'> | null
}

const EMPTY_COPIES: ReadonlyMap<string, string> = new Map()
let relayedCache: {
  views: ReturnType<typeof relayedWslHostsSnapshot>
  envs: AppState['runtimeEnvironments']
  statuses: AppState['runtimeStatusByEnvironmentId']
  relayedToDirect: ReadonlyMap<string, string>
  directToRelayed: ReadonlyMap<string, string>
} | null = null

function getRelayedWslCopyMaps(
  runtimeEnvironments: AppState['runtimeEnvironments'],
  runtimeStatusByEnvironmentId: AppState['runtimeStatusByEnvironmentId']
) {
  const views = relayedWslHostsSnapshot()
  if (views.size === 0) {
    return { relayedToDirect: EMPTY_COPIES, directToRelayed: EMPTY_COPIES }
  }
  if (
    relayedCache?.views === views &&
    relayedCache.envs === runtimeEnvironments &&
    relayedCache.statuses === runtimeStatusByEnvironmentId
  ) {
    return relayedCache
  }
  const relayedToDirect = relayedWslDirectCopies(
    readRelayedWslHosts(),
    runtimeEnvironments,
    runtimeStatusByEnvironmentId
  )
  const directToRelayed = new Map<string, string>()
  for (const [relayedId, directId] of relayedToDirect) {
    directToRelayed.set(directId, relayedId)
  }
  relayedCache = {
    views,
    envs: runtimeEnvironments,
    statuses: runtimeStatusByEnvironmentId,
    relayedToDirect,
    directToRelayed
  }
  return relayedCache
}

function directOverrideFor(
  state: Pick<
    ExecutionHostDisplayLabelState,
    'settings' | 'runtimeEnvironments' | 'sshTargetLabels'
  >,
  hostId: ExecutionHostId
): string | undefined {
  const identity = resolveHostDisplayLabelIdentity(hostId, {
    sshTargetIds: state.sshTargetLabels,
    getEnvironmentById: (id) => runtimeEnvironmentById(state.runtimeEnvironments, id),
    getEnvironmentByManagedSshTargetId: (targetId) =>
      runtimeEnvironmentByManagedSshTargetId(state.runtimeEnvironments, targetId)
  })
  return resolveHostDisplayLabelOverride(state.settings, identity)
}

/** Override-only lookup for screens with their own defaults; resolves managed twins and folded WSL copies. */
export function selectExecutionHostDisplayLabelOverride(
  state: Pick<
    ExecutionHostDisplayLabelState,
    'settings' | 'runtimeEnvironments' | 'runtimeStatusByEnvironmentId' | 'sshTargetLabels'
  >,
  hostId: ExecutionHostId
): string | undefined {
  if (!state.settings?.hostSettingOverrides) {
    return undefined
  }
  const parsed = parseExecutionHostId(hostId)
  if (parsed?.kind === 'runtime') {
    const { relayedToDirect, directToRelayed } = getRelayedWslCopyMaps(
      state.runtimeEnvironments,
      state.runtimeStatusByEnvironmentId
    )
    const directEnvId = relayedToDirect.get(parsed.environmentId)
    if (directEnvId) {
      return (
        directOverrideFor(state, toRuntimeExecutionHostId(directEnvId)) ??
        directOverrideFor(state, hostId)
      )
    }
    const own = directOverrideFor(state, hostId)
    if (own) {
      return own
    }
    const relayedEnvId = directToRelayed.get(parsed.environmentId)
    return relayedEnvId
      ? directOverrideFor(state, toRuntimeExecutionHostId(relayedEnvId))
      : undefined
  }
  return directOverrideFor(state, hostId)
}

/** Prefer the user rename, then published machine/SSH label, then raw host ID. */
export function selectExecutionHostDisplayLabel(
  state: ExecutionHostDisplayLabelState,
  hostId: ExecutionHostId,
  // SSH labels are published per runtime environment when the target is reached through one.
  options: {
    sshEnvironmentId?: string | null
    t?: Translate
    /** A caller that already follows the share catalog can pass its match, including null. */
    sharedHost?: SharedBotHostView | null
    /** Skip saved client-local rename overrides (for rename dialog placeholders). */
    ignoreOverride?: boolean
  } = {}
): string {
  const override = options.ignoreOverride
    ? undefined
    : selectExecutionHostDisplayLabelOverride(state, hostId)
  if (override) {
    return override
  }
  const parsed = parseExecutionHostId(hostId)
  if (parsed?.kind === 'runtime') {
    const environment = runtimeEnvironmentById(state.runtimeEnvironments, parsed.environmentId)
    if (environment) {
      const managedTargetId = getManagedOrcadSshTargetId(environment)
      if (managedTargetId && state.sshTargetLabels.has(managedTargetId)) {
        const sshLabel = state.sshTargetLabels.get(managedTargetId)?.trim()
        if (sshLabel) {
          return sshLabel
        }
      }
      const name = environment.name.trim()
      if (name) {
        return name
      }
    }
    const relayed = relayedWslHostOf(hostId)
    if (relayed) {
      const machine =
        selectExecutionHostDisplayLabelOverride(
          state,
          toRuntimeExecutionHostId(relayed.pairedEnvironmentId)
        ) ||
        runtimeEnvironmentById(
          state.runtimeEnvironments,
          relayed.pairedEnvironmentId
        )?.name.trim() ||
        relayed.pairedName
      return formatRelayedWslHostLabel(relayed.distro, machine, options.t ?? translate)
    }
    const relayedTarget = parseRelayedWslHostEnvironmentId(parsed.environmentId)
    if (relayedTarget) {
      const machine =
        selectExecutionHostDisplayLabelOverride(
          state,
          toRuntimeExecutionHostId(relayedTarget.pairedEnvironmentId)
        ) ||
        runtimeEnvironmentById(
          state.runtimeEnvironments,
          relayedTarget.pairedEnvironmentId
        )?.name.trim()
      const distro = relayedTarget.hostEnvironmentId.replace(/^wsl:/, '')
      if (distro && machine) {
        return (options.t ?? translate)('hosts.relayedWsl.label', '{{distro}} on {{machine}}', {
          distro,
          machine
        })
      }
    }
    const shared =
      options.sharedHost === undefined
        ? sharedBotHostFor({ kind: 'environment', environmentId: parsed.environmentId })
        : options.sharedHost
    if (shared) {
      return (options.t ?? translate)('bots.share.ownersComputer', '{{name}}’s computer', {
        name: shared.ownerName
      })
    }
    const machineName = runtimeHostStatusEntry(
      state.runtimeStatusByEnvironmentId,
      parsed.environmentId
    )?.status?.machineName?.trim()
    if (machineName) {
      return machineName
    }
  }
  if (parsed?.kind === 'ssh') {
    return selectRuntimeAwareSshTargetLabel(
      state,
      options.sshEnvironmentId ?? null,
      parsed.targetId
    )
  }
  // Why: the unrenamed local label is English ("Local Mac"); renames above show as typed.
  return getTranslatedExecutionHostLabel(hostId, options.t)
}

/** Return null for contested ownership; unresolved-owner is routing bookkeeping, never a user-visible machine name. */
export function selectWorktreeHostDisplayLabel(state: AppState, worktreeId: string): string | null {
  const hostId = getExecutionHostIdForWorktree(state, worktreeId)
  if (isUnresolvedOwnerHostId(hostId)) {
    return null
  }
  const parsed = parseExecutionHostId(hostId)
  return selectExecutionHostDisplayLabel(state, hostId, {
    // Why: a label only reads; a twin names the direct SSH target.
    sshEnvironmentId:
      parsed?.kind === 'ssh' ? runtimeEnvironmentIdUnlessTwin(state, worktreeId) : null
  })
}
