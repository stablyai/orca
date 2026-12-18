import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import {
  readOwnerAccounts,
  subscribeOwnerAccounts
} from '@/runtime/provider-accounts/observations/owner-accounts-stream'
import { wslHostDistroForTarget } from '@/runtime/provider-accounts/ownership/wsl-host-account-owner'
import { useTranslate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { parseRoutableExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { AgentChoiceMenu } from './launch-settings/AgentChoiceMenu'
import type {
  AgentPickerDraft,
  AgentPickerEntry
} from '../../../../shared/agent-launch/picker/agent-launch-picker'
import type { AgentPickerEdit } from '../../../../shared/agent-launch/picker/agent-launch-picker-edits'
import { getWslSelectionKey } from '../../../../shared/agent-accounts/codex/codex-selection-lane'
import { isCodexProfileName } from '../../../../shared/agent-launch/startup/codex-profile'

// Not a valid profile name, so it can never collide with one.
const NO_PROFILE = '-'

type CodexProfileCatalog = {
  accountId: string | null | undefined
  profiles: readonly string[]
  profileHomeBinding?: string
}

/** The Codex profiles the launch's host lists for its current account. */
export function useCodexProfiles(entry: AgentPickerEntry): CodexProfileCatalog {
  const executionHostId = entry.draftTarget?.executionHostId
  const worktreeId = entry.draftTarget?.worktreeId
  // A project without a worktree yet still names its runtime, such as WSL, through its repo.
  const repoId = entry.draftTarget?.repoId
  const offered = entry.agent === 'codex' && entry.surfaces.includes('terminal')
  const host = offered ? parseRoutableExecutionHostId(executionHostId) : null
  const hostId = host?.id
  const sshHostId = host?.kind === 'ssh' ? host.id : undefined
  const target = ipcOrRuntimeTargetForHostId(hostId)
  const wslDistro = useAppStoreKeyWhen(
    target?.kind === 'environment',
    'runtimeEnvironments',
    (environments) => (target ? wslHostDistroForTarget(target, environments) : null),
    null
  )
  const environmentId = target?.kind === 'environment' && !wslDistro ? target.environmentId : null
  const localAccountId = useAppStoreKeyWhen(
    target !== null && environmentId === null,
    'settings',
    (settings) => {
      const selection = settings?.activeCodexManagedAccountIdsByRuntime
      return wslDistro
        ? (selection?.wsl[getWslSelectionKey(wslDistro)] ?? null)
        : (selection?.host ?? settings?.activeCodexManagedAccountId ?? null)
    },
    null
  )
  const subscribe = useCallback(
    (listener: () => void) =>
      environmentId ? subscribeOwnerAccounts(environmentId, listener) : () => undefined,
    [environmentId]
  )
  const readAccountId = useCallback(() => {
    const accounts = environmentId && readOwnerAccounts(environmentId)?.snapshot?.codex
    return accounts
      ? (accounts.activeAccountIdsByRuntime?.host ?? accounts.activeAccountId)
      : undefined
  }, [environmentId])
  const pairedAccountId = useSyncExternalStore(subscribe, readAccountId, readAccountId)
  const accountId = environmentId === null ? localAccountId : pairedAccountId
  const request = useMemo(
    () => ({ hostId, sshHostId, worktreeId, repoId, environmentId, accountId }),
    [hostId, sshHostId, worktreeId, repoId, environmentId, accountId]
  )
  const [listed, setListed] = useState<{
    request: typeof request
    profiles: readonly string[]
    profileHomeBinding: string
  }>()
  useEffect(() => {
    const { hostId, sshHostId, worktreeId, repoId, accountId } = request
    const target = ipcOrRuntimeTargetForHostId(hostId)
    // Only a qualified workspace lets local preflight forward the read to a managed SSH host.
    if (!target || accountId === undefined || (sshHostId && !worktreeId)) {
      return
    }
    let current = true
    callRuntimeRpc<{ profiles: string[]; profileHomeBinding?: string }>(
      target,
      'preflight.codexProfiles',
      worktreeId
        ? { worktreeId, ...(sshHostId ? { worktreeHostId: sshHostId } : {}) }
        : repoId
          ? { repoId }
          : {},
      { background: true }
    ).then(
      ({ profiles, profileHomeBinding }) => {
        if (current && profileHomeBinding) {
          setListed({ request, profiles: profiles.filter(isCodexProfileName), profileHomeBinding })
        }
      },
      // Older hosts cannot bind a profile to their launch home.
      () => {}
    )
    return () => {
      current = false
    }
  }, [request])
  return listed?.request === request
    ? { accountId, profiles: listed.profiles, profileHomeBinding: listed.profileHomeBinding }
    : { accountId, profiles: [] }
}

/** Starts this one Codex launch with `--profile <name>`; a host without profile chats opens a terminal. */
export function AgentLaunchCodexProfileRow({
  catalog,
  draft,
  needsReselection,
  onEdit
}: {
  catalog: CodexProfileCatalog
  draft: AgentPickerDraft
  needsReselection: boolean
  onEdit: (edit: AgentPickerEdit) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const { accountId, profileHomeBinding, profiles } = catalog
  const selected = draft.codexProfile
  if (!selected && !profiles.length) {
    return null
  }
  return (
    <>
      <AgentChoiceMenu
        label={t('agentPicker.codexProfile', 'Profile')}
        row
        value={selected ?? NO_PROFILE}
        choices={[
          { value: NO_PROFILE, label: t('agentPicker.codexNoProfile', 'No profile') },
          ...profiles.map((name) => ({ value: name, label: name }))
        ]}
        onChange={(value) => {
          if (value === NO_PROFILE) {
            onEdit({ kind: 'codex-profile', value: undefined })
          } else if (accountId !== undefined && profileHomeBinding && profiles.includes(value)) {
            onEdit({ kind: 'codex-profile', value, accountId, profileHomeBinding })
          }
        }}
      />
      {needsReselection ? (
        <p role="status" className="text-xs text-muted-foreground">
          {t(
            'agentPicker.codexProfileAccountChanged',
            'Choose a profile for the current Codex account or select No profile.'
          )}
        </p>
      ) : null}
    </>
  )
}
