import {
  formatRelayedWslHostLabel,
  relayedWslHostOf
} from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { parseRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import {
  isUnresolvedOwnerHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { getHostSettingOverride } from '../../../../../shared/execution-host/host-setting-overrides'
import { getTranslatedExecutionHostLabel } from '@/runtime/hosts/display/execution-host-label'
import type { Translate } from '@/i18n/use-translate'
import { translate } from '@/i18n/i18n'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { selectRuntimeAwareSshTargetLabel } from '@/store/slices/ssh/runtime-environment-ssh-selectors'
import type { AppState } from '@/store/types'
import type { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { sharedBotHostFor } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { runtimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-host-status-entry'
import { runtimeEnvironmentById } from '@/runtime/hosts/runtime-environment-catalog-index'
import type { SharedBotHostView } from '../../../../../shared/bots/shared-with-me/shared-bot-hosts'

/** Every store field the label reads, for a component that follows only these. */
export const EXECUTION_HOST_LABEL_FIELDS = [
  'settings',
  'runtimeEnvironments',
  'runtimeStatusByEnvironmentId',
  'sshTargetLabels',
  'removedSshTargetLabels',
  'sshStateByEnvironment'
] as const satisfies readonly (keyof AppState)[]

/** Prefer the user rename, then published machine/SSH label, then raw host ID. */
export function selectExecutionHostDisplayLabel(
  state: Pick<AppState, (typeof EXECUTION_HOST_LABEL_FIELDS)[number]>,
  hostId: ExecutionHostId,
  // SSH labels are published per runtime environment when the target is reached through one.
  options: {
    sshEnvironmentId?: string | null
    t?: Translate
    /** A caller that already follows the share catalog can pass its match, including null. */
    sharedHost?: SharedBotHostView | null
  } = {}
): string {
  const override = getHostSettingOverride(state.settings, hostId, 'displayLabel')
  if (override) {
    return override
  }
  const parsed = parseExecutionHostId(hostId)
  if (parsed?.kind === 'runtime') {
    const name = runtimeEnvironmentById(
      state.runtimeEnvironments,
      parsed.environmentId
    )?.name.trim()
    if (name) {
      return name
    }
    const relayed = relayedWslHostOf(hostId)
    if (relayed) {
      const machine =
        runtimeEnvironmentById(
          state.runtimeEnvironments,
          relayed.pairedEnvironmentId
        )?.name.trim() || relayed.pairedName
      return formatRelayedWslHostLabel(relayed.distro, machine, options.t ?? translate)
    }
    const relayedTarget = parseRelayedWslHostEnvironmentId(parsed.environmentId)
    if (relayedTarget) {
      const machine = runtimeEnvironmentById(
        state.runtimeEnvironments,
        relayedTarget.pairedEnvironmentId
      )?.name.trim()
      // An SSH host no longer shared left only its id behind, which names nothing a person knows.
      if (relayedTarget.kind === 'ssh' && machine) {
        return (options.t ?? translate)('hosts.relayedSsh.unlisted', 'SSH host on {{machine}}', {
          machine
        })
      }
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
export function selectWorktreeHostDisplayLabel(
  state: Pick<
    AppState,
    (typeof workspaceOwnerKeys)[number] | (typeof EXECUTION_HOST_LABEL_FIELDS)[number]
  >,
  worktreeId: string
): string | null {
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
