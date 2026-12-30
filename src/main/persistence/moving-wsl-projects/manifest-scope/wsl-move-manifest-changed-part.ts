import type {
  OrcadMigrationCatalogPayload,
  OrcadMigrationDormantStatePayload
} from '#shared/orcad-migration/orcad-migration-manifest'
import type { OrcadMigrationClientStatePayload } from '#shared/orcad-migration/orcad-migration-client-state'
import type { WslMoveChangedPart } from '#shared/wsl-move/wsl-move-driver-types'
import { differingPaths } from './wsl-move-manifest-difference'

type Compared = {
  payload: OrcadMigrationCatalogPayload
  automationsToReenable: unknown
}

type Dormant = Exclude<keyof OrcadMigrationDormantStatePayload, 'version' | 'clientState'>
type Parts<Field extends string> = readonly (readonly [Field, WslMoveChangedPart])[]

// In this order: the first part that changed is the one reported.
const DORMANT_PARTS: Parts<Dormant> = [
  ['automations', 'automations'],
  ['automationRuns', 'automations'],
  ['automationRunHistory', 'automations'],
  ['workspaceSession', 'tabs'],
  ['terminalScrollbackSnapshots', 'tabs'],
  ['worktreeMeta', 'workspace_details'],
  ['worktreeLineage', 'workspace_details'],
  ['workspaceLineage', 'workspace_details'],
  ['sparsePresets', 'other'],
  ['retiredWorktreeNames', 'other'],
  ['retiredWorktreeNamespaces', 'other']
]

const CLIENT_PARTS: Parts<keyof OrcadMigrationClientStatePayload> = [
  ['mobileClientTabSelectionsByDeviceId', 'tabs'],
  ['clientHostedBrowserCloseIntents', 'tabs'],
  ['uiRouting', 'sidebar'],
  ['savedPortForwards', 'other']
]

const CATALOG_PARTS: Parts<Exclude<keyof OrcadMigrationCatalogPayload, 'dormantState'>> = [
  ['folderWorkspaces', 'workspace_details'],
  ['projectGroups', 'sidebar'],
  ['repositories', 'other']
]

/** Letters only, so a key such as a path or an id never shows. */
const FIELD_STEPS = /^\$(?:\[\])?((?:\.[a-zA-Z]+(?![^.[])){1,2})/u

/** What changed while the projects were paused: one fixed word, and field names for the log. */
export function wslMoveChangedPart(
  before: Compared,
  after: Compared
): { part: WslMoveChangedPart; fields: string[] } {
  const found: { part: WslMoveChangedPart; fields: string[] }[] = []
  const compare = (
    field: string,
    part: WslMoveChangedPart,
    left: unknown,
    right: unknown
  ): void => {
    const paths = differingPaths(left, right)
    if (paths.length > 0) {
      found.push({
        part,
        fields: paths.map((path) => `${field}${FIELD_STEPS.exec(path)?.[1] ?? ''}`)
      })
    }
  }
  const compareAll = <T extends object>(
    parts: Parts<string>,
    left: T | undefined,
    right: T | undefined
  ): void => {
    const [old, now] = [left, right].map((side) => new Map(Object.entries(side ?? {})))
    for (const [field, part] of parts) {
      compare(field, part, old.get(field), now.get(field))
    }
  }
  const [left, right] = [before.payload, after.payload]
  compare(
    'automationsToReenable',
    'automations',
    before.automationsToReenable,
    after.automationsToReenable
  )
  compareAll(DORMANT_PARTS, left.dormantState, right.dormantState)
  compareAll(CLIENT_PARTS, left.dormantState?.clientState, right.dormantState?.clientState)
  compareAll(CATALOG_PARTS, left, right)
  return {
    part: found[0]?.part ?? 'other',
    fields: [...new Set(found.flatMap(({ fields }) => fields))]
  }
}
