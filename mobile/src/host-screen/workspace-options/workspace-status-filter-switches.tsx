import { SwitchRow } from './workspace-option-rows'
import type { WorkspaceOptionProps } from './workspace-option-controls'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'

/** "Hide by status", then one switch per board status while it is on, as on the desktop. */
export function WorkspaceStatusFilterSwitches({ model, label }: WorkspaceOptionProps) {
  const t = useMobileTranslation()
  const { filters, workspaceStatuses } = model.view
  const hidden = filters.hiddenWorkspaceStatusIds
  const listed = new Set(workspaceStatuses.map((status) => status.id))
  // A status hidden elsewhere (a paired host's column) keeps a switch, named by its id, so it can be shown again.
  const switches = [
    ...workspaceStatuses,
    ...[...new Set(hidden)].filter((id) => !listed.has(id)).map((id) => ({ id, label: id }))
  ]
  return (
    <>
      <SwitchRow
        label={label}
        value={filters.hideWorkspacesByStatus}
        onChange={(next) => model.settings.setFilter('hideWorkspacesByStatus', next)}
      />
      {filters.hideWorkspacesByStatus &&
        switches.map((status) => (
          <SwitchRow
            key={status.id}
            indent
            label={status.label}
            accessibilityLabel={t(
              'hostScreen.workspaceOptionsSheet.hideStatus',
              'Hide {{status}} workspaces',
              { status: status.label }
            )}
            value={hidden.includes(status.id)}
            onChange={(hide) =>
              model.settings.setFilter(
                'hiddenWorkspaceStatusIds',
                hide ? [...hidden, status.id] : hidden.filter((id) => id !== status.id)
              )
            }
          />
        ))}
    </>
  )
}
