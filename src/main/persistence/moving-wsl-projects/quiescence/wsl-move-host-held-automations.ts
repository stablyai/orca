/**
 * A moved project's automations the WSL host confirmed holding: the copies here stay, disabled,
 * only for undo and a later prune, so user-facing lists skip them and Run Now refuses them.
 * Internal sweeps still see them. Reads only the loaded journal and the local host registry;
 * never asks the host (E9).
 */
import type { Automation } from '../../../../shared/automations/automation-definition'
import type { AutomationListResult } from '../../../../shared/automations/ownership/automation-list-scope'
import { getAutomationRunRepoId } from '../../../../shared/automations/history/automation-run-identity'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { isWslHostRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { listEnvironments } from '../../../../shared/remote-runtime/host-store/runtime-environment-store-operations'
import { isGatedOffWslHost } from '../../../wsl/host-lifecycle/wsl-host-gate'
import {
  readableWslMoveFence,
  wslMoveHostDistro,
  WslMoveProjectFencedError
} from './wsl-move-scope-guard'

type HeldAutomation = Pick<Automation, 'id' | 'projectId' | 'runContext' | 'workspaceId'>

/** Lower-cased distros with a usable WSL host; without one, nothing lists the host's copies. */
type WslHostDistros = ReadonlySet<string>

/** Read only when some copy is held, so a desktop without moves never touches the registry. */
type UserDataPath = () => string

function registeredWslHostDistros(userDataPath: UserDataPath): WslHostDistros {
  try {
    return new Set(
      listEnvironments(userDataPath())
        .filter((environment) => !isGatedOffWslHost(environment))
        .filter(isWslHostRuntimeEnvironment)
        .map((environment) => environment.orcadDeployment.distro.toLowerCase())
    )
  } catch {
    return new Set()
  }
}

/** Held only while the row still targets the moved project and that distro's host is registered. */
function hostHeldDistro(
  automation: HeldAutomation,
  hostDistros: () => WslHostDistros
): string | null {
  const distro = readableWslMoveFence()?.hostHeldAutomations.get(automation.id)
  if (!distro) {
    return null
  }
  const folder = parseWorkspaceKey(automation.workspaceId ?? '')
  const owned =
    wslMoveHostDistro({ repoId: getAutomationRunRepoId(automation) }) === distro &&
    (folder?.type !== 'folder' ||
      wslMoveHostDistro({ folderWorkspaceId: folder.folderWorkspaceId }) === distro)
  return owned && hostDistros().has(distro.toLowerCase()) ? distro : null
}

export function withoutWslMoveHostHeldAutomations(
  result: AutomationListResult,
  userDataPath: UserDataPath
): AutomationListResult {
  if (!readableWslMoveFence()?.hostHeldAutomations.size) {
    return result
  }
  let distros: WslHostDistros | undefined
  const hostDistros = (): WslHostDistros => (distros ??= registeredWslHostDistros(userDataPath))
  const held = new Set(
    result.automations.flatMap((automation) =>
      hostHeldDistro(automation, hostDistros) ? [automation.id] : []
    )
  )
  if (held.size === 0) {
    return result
  }
  return {
    ...result,
    automations: result.automations.filter(({ id }) => !held.has(id)),
    items: result.items.filter(({ automationId }) => !held.has(automationId))
  }
}

/** The host runs its own copy; this one must never start beside it. */
export function assertWslMoveAutomationRunsHere(
  automation: HeldAutomation,
  userDataPath: UserDataPath
): void {
  const distro = hostHeldDistro(automation, () => registeredWslHostDistros(userDataPath))
  if (distro) {
    throw new WslMoveProjectFencedError(distro)
  }
}
