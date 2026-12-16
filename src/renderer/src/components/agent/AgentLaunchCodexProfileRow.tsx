import { useEffect, useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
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
import { isCodexProfileName } from '../../../../shared/agent-launch/startup/codex-profile'

// Not a valid profile name, so it can never collide with one.
const NO_PROFILE = '-'

/** The Codex profiles the launch's host lists; none while unread, or from a host too old to list them. */
function useCodexProfiles(entry: AgentPickerEntry): readonly string[] {
  const [profiles, setProfiles] = useState<readonly string[]>([])
  const executionHostId = entry.draftTarget?.executionHostId
  const worktreeId = entry.draftTarget?.worktreeId
  // A project without a worktree yet still names its runtime, such as WSL, through its repo.
  const repoId = entry.draftTarget?.repoId
  const offered = entry.agent === 'codex' && entry.surfaces.includes('terminal')
  const accountId = useAppStoreKey(
    'settings',
    (settings) =>
      settings?.activeCodexManagedAccountIdsByRuntime?.host ??
      settings?.activeCodexManagedAccountId ??
      null
  )
  useEffect(() => {
    setProfiles([])
    const host = offered ? parseRoutableExecutionHostId(executionHostId) : null
    const target = ipcOrRuntimeTargetForHostId(host?.id)
    // Only a qualified workspace lets local preflight forward the read to a managed SSH host.
    if (!target || (host?.kind === 'ssh' && !worktreeId)) {
      return
    }
    let current = true
    callRuntimeRpc<{ profiles: string[] }>(
      target,
      'preflight.codexProfiles',
      worktreeId
        ? { worktreeId, ...(host?.kind === 'ssh' ? { worktreeHostId: host.id } : {}) }
        : repoId
          ? { repoId }
          : {},
      { background: true }
    ).then(
      (listed) => {
        if (current) {
          setProfiles(listed.profiles.filter(isCodexProfileName))
        }
      },
      // An older host lacks the read; the row stays hidden there.
      () => {}
    )
    return () => {
      current = false
    }
  }, [offered, executionHostId, worktreeId, repoId, accountId])
  return profiles
}

/** Starts this one Codex launch with `--profile <name>`; a host without profile chats opens a terminal. */
export function AgentLaunchCodexProfileRow({
  entry,
  draft,
  onEdit
}: {
  entry: AgentPickerEntry
  draft: AgentPickerDraft
  onEdit: (edit: AgentPickerEdit) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const listed = useCodexProfiles(entry)
  // A kept choice stays shown when the host does not list it, so the user can still clear it.
  const selected = draft.codexProfile
  const profiles = selected && !listed.includes(selected) ? [...listed, selected] : listed
  if (!profiles.length) {
    return null
  }
  return (
    <AgentChoiceMenu
      label={t('agentPicker.codexProfile', 'Profile')}
      row
      value={selected ?? NO_PROFILE}
      choices={[
        { value: NO_PROFILE, label: t('agentPicker.codexNoProfile', 'No profile') },
        ...profiles.map((name) => ({ value: name, label: name }))
      ]}
      onChange={(value) =>
        onEdit({ kind: 'codex-profile', value: value === NO_PROFILE ? undefined : value })
      }
    />
  )
}
