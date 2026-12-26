import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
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
  previewSkillDeletionOnRuntimeTarget,
  runtimeTargetSupportsSkillDelete
} from '../../../runtime/skills/configuration/runtime-skills-client'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import {
  skillDeleteActionLabel,
  skillDeleteBlockedLines,
  skillDeleteNothingToDoLabel,
  skillDeletePlacementSummary,
  skillDeleteRetainedSourceLines
} from './skill-delete-copy'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'

export type SkillDeleteFlow = {
  /** False while the target is unresolved or the host predates the capability. */
  supported: boolean
  /** Distinguish unresolved-target and missing-capability causes; null while checking or when deletion is available. */
  unsupportedReason: string | null
  running: boolean
  result: SkillDeleteResult | null
  dismissResult: () => void
  reprobe: () => void
  requestDelete: (skills: readonly DiscoveredSkill[]) => Promise<boolean>
}

function toRequest(skills: readonly DiscoveredSkill[]): SkillDeleteRequest {
  return {
    operationId: createBrowserUuid(),
    skills: skills.map((skill) => ({
      id: skill.id,
      directoryPath: skill.directoryPath,
      skillFilePath: skill.skillFilePath,
      name: skill.name,
      updatedAt: skill.updatedAt
    }))
  }
}

export function useSkillDeleteFlow(
  runtimeTarget: RuntimeClientTarget | null,
  hostLabel: string | null,
  onDeleted: (result: SkillDeleteResult) => void
): SkillDeleteFlow {
  // Equal again after switching away and back, unlike `runtimeTarget` itself.
  const targetKey = runtimeTarget && getRuntimeTargetHostId(runtimeTarget)
  const confirm = useConfirmationDialog()
  const mountedRef = useMountedRef()
  const [probeGeneration, setProbeGeneration] = useState(0)
  const [capability, setCapability] = useState<
    'checking' | 'supported' | 'unsupported' | 'unavailable'
  >('checking')
  const [running, setRunning] = useState(false)
  const [results, setResults] = useState<ReadonlyMap<typeof targetKey, SkillDeleteResult>>(
    () => new Map()
  )
  const isSelectedTarget = useLatestHandler((key: typeof targetKey) => key === targetKey)
  // The caller refreshes the `runtimeTarget` object it holds now, not the one from before a switch.
  const notifyDeleted = useLatestHandler(onDeleted)

  useEffect(() => {
    let current = true
    setCapability('checking')
    const probe = (attempt: number): void => {
      void runtimeTargetSupportsSkillDelete(runtimeTarget)
        .then((value) => {
          if (current && mountedRef.current) {
            setCapability(value ? 'supported' : 'unsupported')
          }
        })
        .catch(() => {
          if (!current || !mountedRef.current) {
            return
          }
          if (attempt < 2) {
            probe(attempt + 1)
          } else {
            setCapability('unavailable')
          }
        })
    }
    probe(0)
    return () => {
      current = false
    }
  }, [mountedRef, probeGeneration, runtimeTarget])

  const requestDelete = useCallback(
    async (skills: readonly DiscoveredSkill[]): Promise<boolean> => {
      if (!runtimeTarget || skills.length === 0) {
        return false
      }
      const request = toRequest(skills)
      setRunning(true)
      try {
        const plan = await previewSkillDeletionOnRuntimeTarget(runtimeTarget, request)
        if (!isSelectedTarget(targetKey)) {
          return false
        }
        const actionable = plan.skills.filter((skill) => !skill.blocked)
        if (actionable.length === 0) {
          // Persist blocked reasons instead of offering destructive confirmation for a plan that removes nothing.
          setResults((current) => new Map(current).set(targetKey, blockedOnlyResult(plan)))
          toast.error(skillDeleteNothingToDoLabel(plan.skills.length))
          return false
        }
        const confirmed = await confirm({
          title: translate('common.delete', 'Delete'),
          description: [
            skillDeleteActionLabel(actionable.length),
            hostLabel
              ? translate('auto.components.skills.SkillDelete.confirmHost', 'On {{host}}.', {
                  host: hostLabel
                })
              : null,
            skillDeletePlacementSummary(plan),
            // Permanent, so a single-skill delete names the paths themselves.
            actionable.length === 1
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
        if (!confirmed || !isSelectedTarget(targetKey)) {
          return false
        }
        const outcome = await deleteSkillsOnRuntimeTarget(runtimeTarget, request)
        if (!mountedRef.current) {
          return true
        }
        const deleted = outcome.skills.filter((skill) => skill.status === 'deleted').length
        if (deleted > 0) {
          toast.success(skillDeletedToast(deleted))
        }
        setResults((current) => new Map(current).set(targetKey, outcome))
        if (isSelectedTarget(targetKey)) {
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
    [confirm, hostLabel, isSelectedTarget, mountedRef, notifyDeleted, runtimeTarget, targetKey]
  )

  return {
    supported: capability === 'supported',
    unsupportedReason:
      capability === 'supported' || capability === 'checking'
        ? null
        : unsupportedReason(runtimeTarget, capability),
    running,
    result: results.get(targetKey) ?? null,
    dismissResult: useCallback(
      () =>
        setResults((current) => {
          const next = new Map(current)
          next.delete(targetKey)
          return next
        }),
      [targetKey]
    ),
    reprobe: useCallback(() => setProbeGeneration((generation) => generation + 1), []),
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

function unsupportedReason(
  runtimeTarget: RuntimeClientTarget | null,
  capability: 'unsupported' | 'unavailable'
): string {
  // Keep wire error constants separate from the translated explanation shown in this panel.
  if (capability === 'unavailable') {
    return translate(
      'auto.components.skills.SkillDelete.hostUnavailable',
      'Could not reach the selected machine. Refresh and try again.'
    )
  }
  return runtimeTarget
    ? translate(
        'auto.components.skills.SkillDelete.hostUpdateRequired',
        'Update Orca on the selected machine to delete skills.'
      )
    : translate(
        'auto.components.skills.SkillDelete.hostUnresolved',
        'Still finding the machine that owns these skills.'
      )
}

function skillDeletedToast(count: number): string {
  return translate('auto.components.skills.count.deleted', 'Deleted {{count}} skills', {
    count,
    defaultValue_one: 'Deleted {{count}} skill'
  })
}
