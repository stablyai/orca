import { managedAgentPolicy } from '../../../../shared/orca-profiles/managed-device-policy'
import { AgentPermissionMenu } from './launch-settings/AgentPermissionMenu'
import type { AgentPickerEdit } from '../../../../shared/agent-launch/picker/agent-launch-picker-edits'
import type {
  AgentPickerDraft,
  AgentPickerEntry
} from '../../../../shared/agent-launch/picker/agent-launch-picker'

/** A kept setup's permission row in the picker card: its own modes and the inherited default,
 *  which clears its pick. Launch setups keep Permissions as a field under the picker instead. */
export function AgentLaunchSetupPermission({
  entry,
  draft,
  disabled,
  onEdit
}: {
  entry: AgentPickerEntry
  draft: AgentPickerDraft
  disabled?: boolean
  onEdit: (edit: AgentPickerEdit) => void
}): React.JSX.Element | null {
  const managed = !entry.textGeneration && managedAgentPolicy?.defaultPermissionMode
  const permissions = managed
    ? managedAgentPolicy?.allowedPermissionModes
    : entry.keptSetup?.permissions
  if (!permissions) {
    return null
  }
  const noApprovals = permissions.length === 0
  const picked = permissions.find((mode) => mode === draft.choices.permissionMode)
  const defaultPermission = entry.keptSetup?.defaultPermission
  const inherited =
    managed ||
    (noApprovals
      ? 'full-access'
      : defaultPermission?.status === 'ready'
        ? defaultPermission.choice
        : (entry.structured.permissionMode ?? 'own'))
  return (
    <div className="shrink-0">
      <AgentPermissionMenu
        agentId={entry.agent}
        label={entry.label}
        layout="row"
        showInherited={!managed}
        defaultPermission={noApprovals || managed ? undefined : defaultPermission}
        disabled={disabled || noApprovals}
        permission={{
          choice: noApprovals ? 'full-access' : (picked ?? inherited),
          defaultChoice: inherited,
          choices: permissions,
          source: managed || noApprovals || picked ? 'agent' : 'all',
          flag: '',
          argsSetPermission: false,
          onSelect: (choice) =>
            onEdit(
              choice === 'default'
                ? { kind: 'choice', patch: { permissionMode: 'default' } }
                : { kind: 'permission', value: choice }
            )
        }}
      />
    </div>
  )
}
