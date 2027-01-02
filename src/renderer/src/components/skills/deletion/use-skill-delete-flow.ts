import { useCallback, useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import type {
  SkillDeletePlan,
  SkillDeleteRequest,
  SkillDeleteResult
} from '../../../../../shared/skills/deletion/skill-delete-contract'
import type { DiscoveredSkill } from '../../../../../shared/skills/discovery/skills'
import {
  deleteSkillsOnRuntimeTarget,
  previewSkillDeletionOnRuntimeTarget
} from '../../../runtime/skills/configuration/runtime-skills-client'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  skillDeleteActionLabel,
  skillDeleteBlockedLines,
  skillDeleteNothingToDoLabel,
  skillDeletePlacementSummary,
  skillDeleteRetainedSourceLines
} from './skill-delete-copy'
import { skillCopies, skillDeleteRows, skillDeleteRowsIn } from './skill-delete-rows'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'

type SkillDeleteFlow = {
  /** False while the target is unresolved. */
  supported: boolean
  /** Null when deletion is available. */
  unsupportedReason: string | null
  running: boolean
  result: SkillDeleteResult | null
  dismissResult: () => void
  requestDelete: (skills: readonly DiscoveredSkill[]) => Promise<boolean>
}

function toRequest(skills: readonly DiscoveredSkill[]): SkillDeleteRequest {
  return {
    operationId: createBrowserUuid(),
    skills: skills.flatMap((skill) =>
      skillCopies(skill).map(({ id, directoryPath, skillFilePath, updatedAt, folderDigest }) => ({
        id,
        directoryPath,
        skillFilePath,
        name: skill.name,
        updatedAt,
        folderDigest
      }))
    )
  }
}

export function useSkillDeleteFlow(
  runtimeTarget: RuntimeClientTarget | null,
  hostLabel: string | null,
  onDeleted: (result: SkillDeleteResult) => void
): SkillDeleteFlow {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const mountedRef = useMountedRef()
  const [running, setRunning] = useState(false)
  const [results, setResults] = useState<
    ReadonlyMap<RuntimeClientTarget | null, SkillDeleteResult>
  >(() => new Map())
  const isSelectedTarget = useLatestHandler(
    (target: RuntimeClientTarget) => target === runtimeTarget
  )
  // After switching away and back, the caller's current callback refreshes the list.
  const notifyDeleted = useLatestHandler(onDeleted)

  const requestDelete = useCallback(
    async (skills: readonly DiscoveredSkill[]): Promise<boolean> => {
      if (!runtimeTarget || skills.length === 0) {
        return false
      }
      const request = toRequest(skills)
      setRunning(true)
      try {
        const plan = await previewSkillDeletionOnRuntimeTarget(runtimeTarget, request)
        if (!isSelectedTarget(runtimeTarget)) {
          return false
        }
        const actionable = plan.skills.filter((skill) => !skill.blocked)
        if (actionable.length === 0) {
          // Persist blocked reasons instead of offering destructive confirmation for a plan that removes nothing.
          setResults((current) => new Map(current).set(runtimeTarget, blockedOnlyResult(plan)))
          toast.error(skillDeleteNothingToDoLabel(skills.length))
          return false
        }
        const rows = skillDeleteRows(skills, plan)
        const removedRows = skillDeleteRowsIn(rows, actionable)
        const confirmed = await confirm({
          title: translate('common.delete', 'Delete'),
          description: [
            skillDeleteActionLabel(removedRows.length),
            hostLabel
              ? translate('auto.components.skills.SkillDelete.confirmHost', 'On {{host}}.', {
                  host: hostLabel
                })
              : null,
            skillDeletePlacementSummary(plan),
            // Permanent, so name what goes along unselected, or the paths of a single skill.
            rows.length > skills.length ? removedRows.map((row) => row.name).join(', ') : null,
            removedRows.length === 1
              ? actionable.flatMap((skill) => skill.placements.map((p) => p.path)).join('\n')
              : null,
            ...skillDeleteRetainedSourceLines(plan),
            ...skillDeleteBlockedLines(plan),
            translate(
              'auto.components.skills.SkillDelete.confirmPermanent',
              'This cannot be undone.'
            )
          ]
            .filter((line): line is string => Boolean(line))
            .join('\n'),
          confirmLabel: translate('common.delete', 'Delete'),
          confirmVariant: 'destructive'
        })
        if (!confirmed || !isSelectedTarget(runtimeTarget)) {
          return false
        }
        const outcome = await deleteSkillsOnRuntimeTarget(runtimeTarget, request)
        if (!mountedRef.current) {
          return true
        }
        const rowsWhere = (deleted: boolean) =>
          skillDeleteRowsIn(
            rows,
            outcome.skills.filter((skill) => (skill.status === 'deleted') === deleted)
          )
        const kept = rowsWhere(false)
        // Only what the host reports as deleted: a skill it leaves out stayed with its pack.
        const deleted = rowsWhere(true).filter((row) => !kept.includes(row)).length
        if (deleted > 0) {
          toast.success(skillDeletedToast(deleted))
        }
        setResults((current) => new Map(current).set(runtimeTarget, outcome))
        if (isSelectedTarget(runtimeTarget)) {
          notifyDeleted(outcome)
        }
        return true
      } catch (error) {
        toast.error(
          readIpcErrorDetail(error) ??
            translate('auto.components.skills.SkillDelete.failed', 'Could not delete skills')
        )
        return false
      } finally {
        if (mountedRef.current) {
          setRunning(false)
        }
      }
    },
    [confirm, hostLabel, isSelectedTarget, mountedRef, notifyDeleted, runtimeTarget]
  )

  return {
    supported: runtimeTarget !== null,
    unsupportedReason: runtimeTarget
      ? null
      : t(
          'auto.components.skills.SkillDelete.hostUnresolved',
          'Still finding the machine that owns these skills.'
        ),
    running,
    result: results.get(runtimeTarget) ?? null,
    dismissResult: useCallback(
      () =>
        setResults((current) => {
          const next = new Map(current)
          next.delete(runtimeTarget)
          return next
        }),
      [runtimeTarget]
    ),
    requestDelete
  }
}

/** Project non-actionable plans into the same per-reason result band as completed deletes. */
function blockedOnlyResult(plan: SkillDeletePlan): SkillDeleteResult {
  return {
    operationId: plan.operationId,
    skills: plan.skills.map((skill) => ({
      id: skill.id,
      name: skill.name,
      status: 'skipped' as const,
      ...(skill.blocked ? { blocked: skill.blocked } : {}),
      removedPaths: []
    }))
  }
}

function skillDeletedToast(count: number): string {
  return translate('auto.components.skills.count.deleted', 'Deleted {{count}} skills', {
    count,
    defaultValue_one: 'Deleted {{count}} skill'
  })
}
