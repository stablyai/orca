import {
  formatRelayedWslHostLabel,
  relayedWslHostOf
} from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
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
} from '@/components/sidebar/host-lifecycle/host-rename-remove'
import { getTranslatedExecutionHostLabel } from '@/runtime/hosts/display/execution-host-label'
import type { Translate } from '@/i18n/use-translate'
import { translate } from '@/i18n/i18n'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { selectRuntimeAwareSshTargetLabel } from '@/store/slices/ssh/runtime-environment-ssh-selectors'
import type { AppState } from '@/store/types'
import { sharedBotHostFor } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { runtimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-host-status-entry'
import { runtimeEnvironmentById } from '@/runtime/hosts/runtime-environment-catalog-index'
import type { SharedBotHostView } from '../../../../../shared/bots/shared-bot-hosts'

/** Override-only lookup for screens with their own defaults; resolves managed SSH twins and folded WSL hosts. */
export const selectExecutionHostDisplayLabelOverride = (
  state: Pick<AppState, 'settings' | 'runtimeEnvironments' | 'sshTargetLabels'> &
    Partial<Pick<AppState, 'runtimeStatusByEnvironmentId'>>,
  hostId: ExecutionHostId
): string | undefined =>
  resolveHostDisplayLabelOverride(state.settings, resolveHostDisplayLabelIdentity(hostId, state))

export const selectHostRenameDerivedLabel = (
  state: AppState,
  hostId: ExecutionHostId,
  t?: Translate
): string =>
  selectExecutionHostDisplayLabel(
    state,
    resolveHostDisplayLabelIdentity(hostId, state).canonicalHostId,
    { t, ignoreOverride: true }
  )

/** Prefer the user rename, then published machine/SSH label, then raw host ID. */
export function selectExecutionHostDisplayLabel(
  state: AppState,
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
    const name = runtimeEnvironmentById(
      state.runtimeEnvironments,
      parsed.environmentId
    )?.name.trim()
    if (name) {
      return name
    }
    const relayed = relayedWslHostOf(hostId)
    const parentLabel = (envId: string): string | undefined =>
      selectExecutionHostDisplayLabelOverride(state, toRuntimeExecutionHostId(envId)) ||
      runtimeEnvironmentById(state.runtimeEnvironments, envId)?.name.trim()
    if (relayed) {
      const machine = parentLabel(relayed.pairedEnvironmentId) || relayed.pairedName
      return formatRelayedWslHostLabel(relayed.distro, machine, options.t ?? translate)
    }
    const relayedTarget = parseRelayedWslHostEnvironmentId(parsed.environmentId)
    if (relayedTarget) {
      const machine = parentLabel(relayedTarget.pairedEnvironmentId)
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
