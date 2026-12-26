import { workspaceStatusFilterChoices } from '../../../../src/shared/workspace-view/workspace-row-filters'
import { SwitchRow } from './workspace-option-rows'
import type { WorkspaceOptionProps } from './workspace-option-controls'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { translateWorkspaceStatusLabel } from '../../worktree/workspace-list/workspace-status-label'

/** "Hide by status", then one switch per board status while it is on, as on the desktop. */
export function WorkspaceStatusFilterSwitches({ model, label }: WorkspaceOptionProps) {
  const t = useMobileTranslation()
  const { filters, workspaceStatuses } = model.view
  const hidden = filters.hiddenWorkspaceStatusIds
  const switches = workspaceStatusFilterChoices(workspaceStatuses, hidden)
  return (
    <>
      <SwitchRow
        label={label}
        value={filters.hideWorkspacesByStatus}
        onChange={(next) => model.settings.setFilter('hideWorkspacesByStatus', next)}
      />
      {filters.hideWorkspacesByStatus &&
        switches.map((status) => {
          const statusLabel = translateWorkspaceStatusLabel(status, t)
          return (
            <SwitchRow
              key={status.id}
              indent
              label={statusLabel}
              accessibilityLabel={t(
                'hostScreen.workspaceOptionsSheet.hideStatus',
                'Hide {{status}} workspaces',
                { status: statusLabel }
              )}
              value={hidden.includes(status.id)}
              onChange={(hide) =>
                model.settings.setFilter(
                  'hiddenWorkspaceStatusIds',
                  hide ? [...hidden, status.id] : hidden.filter((id) => id !== status.id)
                )
              }
            />
          )
        })}
    </>
  )
}
