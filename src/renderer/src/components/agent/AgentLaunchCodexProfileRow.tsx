import { useEffect, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { NativeChatSessionOptionRows } from '../native-chat/session/options/controls/NativeChatSessionOptionRows'
import type {
  AgentPickerDraft,
  AgentPickerEntry
} from '../../../../shared/agent-launch/picker/agent-launch-picker'
import type { AgentPickerEdit } from '../../../../shared/agent-launch/picker/agent-launch-picker-edits'
import { isCodexProfileName } from '../../../../shared/agent-launch/startup/codex-profile'
import { codexProfileChatOffered } from '@/lib/agent-session/launch/codex-profile-chat-support'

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
  useEffect(() => {
    setProfiles([])
    const target = offered ? structuredAgentSessionTargetForHost(executionHostId) : null
    if (!target) {
      return
    }
    let current = true
    callRuntimeRpc<{ profiles: string[] }>(
      target,
      'preflight.codexProfiles',
      worktreeId ? { worktreeId } : repoId ? { repoId } : {},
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
  }, [offered, executionHostId, worktreeId, repoId])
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
    <NativeChatSessionOptionRows
      options={[
        {
          id: 'codexProfile',
          label: t('agentPicker.codexProfile', 'Profile'),
          description: codexProfileChatOffered(entry.draftTarget?.executionHostId)
            ? t(
                'agentPicker.codexProfileChatDescription',
                'Codex config profile for this tab, in a terminal or a chat.'
              )
            : t(
                'agentPicker.codexProfileDescription',
                'Codex config profile for this tab. A profile opens Codex as a terminal.'
              ),
          category: 'model_config',
          kind: {
            type: 'select',
            currentValue: draft.codexProfile ?? NO_PROFILE,
            choices: [
              { value: NO_PROFILE, label: t('agentPicker.codexNoProfile', 'No profile') },
              ...profiles.map((name) => ({ value: name, label: name }))
            ]
          },
          valueSource: 'default',
          transport: 'agent-session',
          settable: true
        }
      ]}
      shownReason={null}
      pendingIds={new Set()}
      divided={false}
      layout="inline"
      onSet={(_, value) =>
        onEdit({ kind: 'codex-profile', value: value === NO_PROFILE ? undefined : String(value) })
      }
      onAction={() => {}}
    />
  )
}
