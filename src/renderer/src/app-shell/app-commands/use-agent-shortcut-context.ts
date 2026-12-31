import { useLayoutEffect, useMemo, useSyncExternalStore } from 'react'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'
import { ALL_TUI_AGENTS } from '#shared/agent-launch/catalog/tui-agent-display-names'
import { normalizeDisabledTuiAgents } from '#shared/agent-launch/catalog/tui-agent-selection'
import { agentTabActionId } from '#shared/keybindings/definitions'
import { agentShortcutOverrides } from '#shared/keybindings/keybinding-feature-gates'
import type { KeybindingOverrides } from '#shared/keybindings/types'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import {
  isRuntimeHostContactRevoked,
  lastVerifiedRuntimeStatus
} from '#shared/remote-runtime/host-status/runtime-host-status'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import {
  getRuntimeEnvironmentRevision,
  onRuntimeEnvironmentRevisionsPublished
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { useHostAgentMenuSettings } from '@/runtime/agent-launch-settings/use-host-agent-launch-preferences'
import { useShallow } from '@/store/shallow'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAppStoreFieldsWhen, useAppStoreKeyWhen } from '@/store/use-app-store-keys'

const NONE = [] as const
const shortcutAgents = (ids: unknown) => normalizeDisabledTuiAgents(ids).sort()

/** Mirror the launching host's choices only when someone has bound an agent shortcut. */
export function useAgentShortcutContext(keybindings: KeybindingOverrides) {
  const bound = useMemo(
    () => ALL_TUI_AGENTS.some((id) => keybindings[agentTabActionId(id)]?.length),
    [keybindings]
  )
  const worktreeId = useAppStoreKeyWhen(bound, 'activeWorktreeId', (id) => id, null)
  const local = useAppStoreKeyWhen(
    bound,
    'settings',
    useShallow((s) => s?.disabledTuiAgents ?? NONE),
    NONE
  )
  const runtime = useAppStoreFieldsWhen(
    !!worktreeId,
    workspaceOwnerKeys,
    useShallow((s) => {
      const host = parseExecutionHostId(getExecutionHostIdForWorktree(s, worktreeId))
      return host?.kind === 'runtime'
        ? { executionHostId: host.id, environmentId: host.environmentId }
        : null
    }),
    null
  )
  const pairingRevision = useSyncExternalStore(
    runtime ? onRuntimeEnvironmentRevisionsPublished : subscribeToNothing,
    () => (runtime ? getRuntimeEnvironmentRevision(runtime.environmentId) : undefined),
    () => undefined
  )
  const status = useRuntimeHostStatusSelector(runtime?.environmentId, (entry) => entry)
  const owner = runtime
    ? {
        ...runtime,
        pairingRevision,
        runtimeId: lastVerifiedRuntimeStatus(status)?.runtimeId,
        contact: `${status?.connectionGeneration}:${status?.hostContactEpoch}:${isRuntimeHostContactRevoked(status)}`
      }
    : null
  const { settings } = useHostAgentMenuSettings(owner, null, !!owner, false)
  const floating = useShallow(shortcutAgents)(local)
  const remote = useShallow(shortcutAgents)(settings?.disabledTuiAgents)
  const disabled = owner ? remote : floating
  const context = useMemo(
    () => (disabled.length || floating.length ? { worktreeId, disabled, floating } : null),
    [worktreeId, disabled, floating]
  )
  useLayoutEffect(() => {
    window.api.ui.setAgentShortcutContext?.(context)
  }, [context])
  return useMemo(
    () =>
      context
        ? agentShortcutOverrides(keybindings, context)
        : { active: keybindings, floating: keybindings },
    [keybindings, context]
  )
}
