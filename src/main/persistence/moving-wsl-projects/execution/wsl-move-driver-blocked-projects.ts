/**
 * When a distro's projects can't all be exported, which ones to leave on this computer so the rest
 * can move. Reads only: each check is one more export, made only after the full one failed.
 */
import type { Automation } from '#shared/automations/automation-definition'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import { getAutomationRunRepoId } from '#shared/automations/history/automation-run-identity'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  isWorktreeHostIdentity
} from '#shared/worktree/host-qualified-identity'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { unqualifyOrcadMigrationOwnerKey } from '../../migrating-orcad-catalog/source/catalog/orcad-source-scope'
import { wslMoveRowKey, type WslMoveRowRef } from '../cutover-recovery/wsl-move-retained-source'
import type { WslMoveScope, WslMoveScopeRefusal } from '../manifest-scope/wsl-move-scope'

export type WslMoveCrossProjectRows = {
  automations: readonly Pick<
    Automation,
    'id' | 'projectId' | 'workspaceId' | 'runContext' | 'sourceContext'
  >[]
  runs: readonly Pick<
    AutomationRun,
    'automationId' | 'workspaceId' | 'runContext' | 'sourceContext'
  >[]
  /** Workspace ids or keys. */
  lineage: readonly { child: string; parent: string }[]
}

/** What one export check found; `reasons` are user-facing. */
export type WslMoveExportCheck<T> = { exported: T } | { reasons: readonly string[] }

type OwnerFields = Pick<Automation, 'workspaceId' | 'runContext' | 'sourceContext'>

/** Undefined for another host's workspace: it can carry a moving project's id. */
function rowKeyOfWorkspace(workspaceId: string): string | undefined {
  if (
    isWorktreeHostIdentity(workspaceId) &&
    getExecutionHostIdFromWorktreeHostIdentity(workspaceId) !== LOCAL_EXECUTION_HOST_ID
  ) {
    return undefined
  }
  const id = unqualifyOrcadMigrationOwnerKey(workspaceId)
  const parsed = parseWorkspaceKey(id)
  return parsed?.type === 'folder'
    ? wslMoveRowKey({ kind: 'folder', id: parsed.folderWorkspaceId })
    : wslMoveRowKey({
        kind: 'repo',
        id: getRepoIdFromWorktreeId(parsed?.type === 'worktree' ? parsed.worktreeId : id)
      })
}

/** The moving projects holding a parent or child of one of `ref`'s workspaces. */
export function wslMoveLinkedProjects(
  ref: WslMoveRowRef,
  moving: readonly WslMoveRowRef[],
  { lineage }: Pick<WslMoveCrossProjectRows, 'lineage'>
): WslMoveRowRef[] {
  const own = wslMoveRowKey(ref)
  const linked = new Set(
    lineage.flatMap(({ child, parent }) => {
      const ends = [child, parent].flatMap((end) => rowKeyOfWorkspace(end) ?? [])
      return ends.includes(own) ? ends : []
    })
  )
  return moving.filter((other) => linked.has(wslMoveRowKey(other)))
}

function rowKeysOf({ workspaceId, runContext, sourceContext }: OwnerFields): string[] {
  const keys = [runContext, sourceContext].flatMap((context) =>
    context?.repoId && (context.hostId ?? LOCAL_EXECUTION_HOST_ID) === LOCAL_EXECUTION_HOST_ID
      ? [wslMoveRowKey({ kind: 'repo', id: context.repoId })]
      : []
  )
  const workspaceKey = workspaceId ? rowKeyOfWorkspace(workspaceId) : undefined
  return workspaceKey ? [...keys, workspaceKey] : keys
}

/**
 * The projects in groups that export only together: an automation and its runs move whole.
 * `nested`: also those whose workspaces are nested, which the host links only within one move.
 */
export function wslMoveProjectsMovingTogether(
  refs: readonly WslMoveRowRef[],
  { automations, runs, lineage }: WslMoveCrossProjectRows,
  { nested = false }: { nested?: boolean } = {}
): WslMoveRowRef[][] {
  const groupOf = new Map(refs.map((ref) => [wslMoveRowKey(ref), [ref]]))
  const owners = new Map<string, Set<string>>()
  const own = (automationId: string, keys: readonly string[]): void => {
    const held = owners.get(automationId) ?? new Set<string>()
    keys.forEach((key) => held.add(key))
    owners.set(automationId, held)
  }
  for (const automation of automations) {
    own(automation.id, [
      wslMoveRowKey({ kind: 'repo', id: getAutomationRunRepoId(automation) }),
      ...rowKeysOf(automation)
    ])
  }
  for (const run of runs) {
    own(run.automationId, rowKeysOf(run))
  }
  const links = nested
    ? lineage.map(({ child, parent }) =>
        [child, parent].flatMap((end) => rowKeyOfWorkspace(end) ?? [])
      )
    : []
  for (const keys of [...owners.values(), ...links]) {
    const groups = new Set([...keys].flatMap((key) => groupOf.get(key) ?? []).map(groupFor))
    if (groups.size > 1) {
      const joined = [...groups].flat()
      joined.forEach((ref) => groupOf.set(wslMoveRowKey(ref), joined))
    }
  }
  return [...new Set(groupOf.values())]

  function groupFor(ref: WslMoveRowRef): WslMoveRowRef[] {
    return groupOf.get(wslMoveRowKey(ref)) ?? [ref]
  }
}

/**
 * Halves the projects until each failure is one group's, so a few bad ones cost few checks. Of two
 * that clash only with each other, the one listed first still moves.
 */
export async function leaveOutBlockedWslMoveProjects<T>(
  groups: readonly WslMoveRowRef[][],
  /** What the export of all of them said. */
  failed: { reasons: readonly string[] },
  check: (refs: readonly WslMoveRowRef[]) => Promise<WslMoveExportCheck<T>>
): Promise<{ moving: WslMoveRowRef[]; exported: T | null; left: WslMoveScope['refused'] }> {
  let moving: WslMoveRowRef[] = []
  let exported: T | null = null
  const left: WslMoveScope['refused'] = []
  const add = async (
    batch: readonly WslMoveRowRef[][],
    known?: { reasons: readonly string[] }
  ): Promise<void> => {
    const refs = batch.flat()
    const result = known ?? (await check([...moving, ...refs]))
    if ('exported' in result) {
      moving = [...moving, ...refs]
      exported = result.exported
      return
    }
    if (batch.length > 1) {
      const half = Math.ceil(batch.length / 2)
      await add(batch.slice(0, half))
      await add(batch.slice(half))
      return
    }
    const clashes = moving.length > 0 && 'exported' in (await check(refs))
    const reason: WslMoveScopeRefusal = clashes
      ? 'saved-state-clash'
      : refs.length > 1
        ? 'shared-automation-blocked'
        : 'saved-state-blocked'
    left.push(
      ...refs.map(({ kind, id }) => ({
        kind: kind === 'repo' ? ('repo' as const) : ('folder-workspace' as const),
        id,
        reason,
        ...(result.reasons.length > 0 ? { details: [...result.reasons] } : {})
      }))
    )
  }
  await add(groups, failed)
  return { moving, exported, left }
}
