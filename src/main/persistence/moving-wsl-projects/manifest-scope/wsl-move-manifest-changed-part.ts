import type {
  OrcadMigrationCatalogPayload,
  OrcadMigrationDormantStatePayload
} from '#shared/orcad-migration/orcad-migration-manifest'
import {
  WSL_MOVE_CHANGED_PART_VALUES,
  type WslMoveChangedPart
} from '#shared/wsl-move/wsl-move-driver-types'
import { differingPaths } from './wsl-move-manifest-difference'

type Compared = {
  payload: OrcadMigrationCatalogPayload
  automationsToReenable: unknown
}

function partsOf({
  payload: { dormantState, folderWorkspaces, projectGroups, ...catalog },
  automationsToReenable
}: Compared): Record<WslMoveChangedPart, object> {
  const {
    automations,
    automationRuns,
    automationRunHistory,
    workspaceSession,
    terminalScrollbackSnapshots,
    worktreeMeta,
    worktreeLineage,
    workspaceLineage,
    clientState,
    ...rest
  }: Partial<OrcadMigrationDormantStatePayload> = dormantState ?? {}
  const {
    mobileClientTabSelectionsByDeviceId,
    clientHostedBrowserCloseIntents,
    uiRouting,
    ...restOfClient
  } = clientState ?? {}
  return {
    automations: { automationsToReenable, automations, automationRuns, automationRunHistory },
    tabs: {
      workspaceSession,
      terminalScrollbackSnapshots,
      mobileClientTabSelectionsByDeviceId,
      clientHostedBrowserCloseIntents
    },
    workspace_details: { worktreeMeta, worktreeLineage, workspaceLineage, folderWorkspaces },
    sidebar: { uiRouting, projectGroups },
    other: { ...rest, ...restOfClient, ...catalog }
  }
}

/** Letters only, so a key such as a path or an id never shows. */
const FIELD_STEPS = /^\$\.([a-zA-Z]+)(?:\[\])?((?:\.[a-zA-Z]+(?![^.[])){0,2})/u

/** What changed while the projects were paused: one fixed word, and field names for the log. */
export function wslMoveChangedPart(
  before: Compared,
  after: Compared
): { part: WslMoveChangedPart; fields: string[] } {
  const [left, right] = [partsOf(before), partsOf(after)]
  const paths = WSL_MOVE_CHANGED_PART_VALUES.map((part) => ({
    part,
    found: differingPaths(left[part], right[part])
  }))
  const fields = paths.flatMap(({ found }) =>
    found.map((path) => (FIELD_STEPS.exec(path) ?? []).slice(1).join(''))
  )
  return {
    part: paths.find(({ found }) => found.length > 0)?.part ?? 'other',
    fields: [...new Set(fields)]
  }
}
