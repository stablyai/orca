import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { skillDeleteNothingToDoLabel } from '@/components/skills/deletion/skill-delete-copy'
import { useMountedRef } from '@/hooks/useMountedRef'
import { translate } from '@/i18n/i18n'
import type { BundledSkillTarget } from '@/lib/skills/runtime/bundled-skill-target'
import {
  deleteSkillsOnRuntimeTarget,
  previewSkillDeletionOnRuntimeTarget,
  runtimeTargetSupportsSkillDelete
} from '@/runtime/skills/configuration/runtime-skills-client'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { bundledSkillNames } from '../../../../../shared/skills/bundled/bundled-skill-names'
import type { SkillDeleteResult } from '../../../../../shared/skills/deletion/skill-delete-contract'
import type { SkillDiscoveryTarget } from '../../../../../shared/skills/discovery/skills'
import {
  discoverInstalledAgentSkills,
  getRuntimeScopedSkillDiscoveryKey,
  notifyInstalledAgentSkillsChanged
} from '../discovery/installed-agent-skill-discovery'
import {
  findInstalledAgentSkillsNamed,
  GLOBAL_AGENT_SKILL_SOURCE_KINDS
} from '../discovery/useInstalledAgentSkills'
import { useActiveProjectSkillRuntime } from '../runtime/useActiveProjectSkillRuntime'
import {
  blockedOnlyRemoveResult,
  buildBundledSkillDeleteRequest,
  buildBundledSkillRemoveConfirmationOptions,
  filterActionableDeleteRequest,
  mergeDeleteOutcomeWithBlockedPlan
} from './bundled-skill-remove-plan'

export type BundledSkillRemove = {
  supported: boolean
  removing: boolean
  result: SkillDeleteResult | null
  dismissResult: () => void
  remove: () => Promise<boolean>
}

export type UseBundledSkillRemoveOptions = {
  title: string
  skillNames: readonly string[]
  enabled: boolean
  target?: BundledSkillTarget | null
  discoveryTarget?: SkillDiscoveryTarget
  removeDescription?: string
  onRemoved?: () => void
}

async function runWithFinalizer<T>(work: () => Promise<T>, onFinally: () => void): Promise<T> {
  try {
    return await work()
  } finally {
    onFinally()
  }
}

export function useBundledSkillRemove({
  title,
  skillNames,
  enabled,
  target,
  discoveryTarget,
  removeDescription,
  onRemoved
}: UseBundledSkillRemoveOptions): BundledSkillRemove {
  const confirm = useConfirmationDialog()
  const mountedRef = useMountedRef()
  const activeTarget = useActiveProjectSkillRuntime().bundledSkillTarget
  const resolvedTarget = target === undefined ? activeTarget : target
  const targetKind = discoveryTarget ? 'local' : (resolvedTarget?.kind ?? null)
  const targetEnvironmentId =
    !discoveryTarget && resolvedTarget?.kind === 'environment' ? resolvedTarget.environmentId : null

  const runtimeTarget = useMemo<RuntimeClientTarget | null>(() => {
    if (targetKind === 'local') {
      return { kind: 'local' }
    }
    if (targetKind === 'environment' && targetEnvironmentId) {
      return { kind: 'environment', environmentId: targetEnvironmentId }
    }
    return null
  }, [targetEnvironmentId, targetKind])

  const candidateNamesKey = useMemo(
    () =>
      [...new Set(skillNames.flatMap((name) => bundledSkillNames(name)))]
        .map((name) => name.trim().toLowerCase())
        .filter(Boolean)
        .sort()
        .join('\n'),
    [skillNames]
  )
  const candidateNames = useMemo(
    () => (candidateNamesKey ? candidateNamesKey.split('\n') : []),
    [candidateNamesKey]
  )
  const scopeKey = useMemo(
    () =>
      runtimeTarget && candidateNames.length > 0
        ? getRuntimeScopedSkillDiscoveryKey(
            runtimeTarget,
            discoveryTarget,
            candidateNames,
            GLOBAL_AGENT_SKILL_SOURCE_KINDS
          )
        : null,
    [candidateNames, discoveryTarget, runtimeTarget]
  )

  const [supported, setSupported] = useState(false)
  const [removingScopes, setRemovingScopes] = useState<ReadonlySet<string>>(() => new Set())
  const [resultsByScope, setResultsByScope] = useState<ReadonlyMap<string, SkillDeleteResult>>(
    () => new Map()
  )
  const runningScopesRef = useRef(new Set<string>())

  useEffect(() => {
    if (!enabled || !runtimeTarget || candidateNames.length === 0) {
      setSupported(false)
      return
    }
    let current = true
    void runtimeTargetSupportsSkillDelete(runtimeTarget)
      .then((value) => {
        if (current && mountedRef.current) {
          setSupported(value)
        }
      })
      .catch(() => {
        if (current && mountedRef.current) {
          setSupported(false)
        }
      })
    return () => {
      current = false
    }
  }, [candidateNames.length, enabled, mountedRef, runtimeTarget])

  const setScopeResult = useCallback((key: string, next: SkillDeleteResult | null) => {
    setResultsByScope((current) => {
      const updated = new Map(current)
      if (next) {
        updated.set(key, next)
      } else {
        updated.delete(key)
      }
      return updated
    })
  }, [])

  const dismissResult = useCallback(() => {
    if (scopeKey) {
      setScopeResult(scopeKey, null)
    }
  }, [scopeKey, setScopeResult])

  const remove = useCallback(async (): Promise<boolean> => {
    if (!scopeKey || !runtimeTarget || candidateNames.length === 0) {
      return false
    }
    if (runningScopesRef.current.has(scopeKey)) {
      return false
    }
    runningScopesRef.current.add(scopeKey)
    setRemovingScopes((current) => new Set(current).add(scopeKey))
    setScopeResult(scopeKey, null)
    return runWithFinalizer(
      async () => {
        let deleteStarted = false
        try {
          // Force-scan right before preview so updatedAt matches disk and avoids false stale blocks.
          const discovery = await discoverInstalledAgentSkills(
            true,
            discoveryTarget,
            runtimeTarget,
            candidateNames,
            GLOBAL_AGENT_SKILL_SOURCE_KINDS
          )
          const matched = findInstalledAgentSkillsNamed(discovery.skills, candidateNames, {
            sourceKinds: GLOBAL_AGENT_SKILL_SOURCE_KINDS,
            sources: discovery.sources
          })
          if (matched.length === 0) {
            notifyInstalledAgentSkillsChanged()
            onRemoved?.()
            toast.message(
              translate(
                'auto.components.settings.AgentSkillSetupPanel.removeAlreadyGone',
                'This skill is already removed.'
              )
            )
            return false
          }
          const request = buildBundledSkillDeleteRequest(matched, discoveryTarget)
          const plan = await previewSkillDeletionOnRuntimeTarget(runtimeTarget, request)
          if (!plan.skills.some((skill) => !skill.blocked)) {
            if (mountedRef.current) {
              setScopeResult(scopeKey, blockedOnlyRemoveResult(plan))
            }
            toast.error(skillDeleteNothingToDoLabel(plan.skills.length))
            return false
          }
          const confirmed = await confirm(
            buildBundledSkillRemoveConfirmationOptions({
              title,
              plan,
              candidateNames,
              runtimeTarget,
              resolvedTarget,
              removeDescription
            })
          )
          if (!confirmed) {
            return false
          }
          deleteStarted = true
          const outcome = await deleteSkillsOnRuntimeTarget(
            runtimeTarget,
            filterActionableDeleteRequest(request, plan)
          )
          const mergedOutcome = mergeDeleteOutcomeWithBlockedPlan(plan, outcome)
          const deletedCount = mergedOutcome.skills.filter(
            (skill) => skill.status === 'deleted'
          ).length
          const hasIncomplete = mergedOutcome.skills.some((skill) => skill.status !== 'deleted')
          if (mountedRef.current) {
            setScopeResult(scopeKey, hasIncomplete ? mergedOutcome : null)
          }
          if (deletedCount > 0) {
            toast.success(
              translate(
                'auto.components.settings.AgentSkillSetupPanel.removedToast',
                'Removed {{title}}.',
                { title }
              )
            )
          }
          notifyInstalledAgentSkillsChanged()
          onRemoved?.()
          return deletedCount > 0
        } catch (error) {
          toast.error(
            error instanceof Error
              ? error.message
              : translate(
                  'auto.components.settings.AgentSkillSetupPanel.removeFailed',
                  'Could not remove skill.'
                )
          )
          if (deleteStarted) {
            notifyInstalledAgentSkillsChanged()
            onRemoved?.()
          }
          return false
        }
      },
      () => {
        runningScopesRef.current.delete(scopeKey)
        if (mountedRef.current) {
          setRemovingScopes((current) => {
            if (!current.has(scopeKey)) {
              return current
            }
            const next = new Set(current)
            next.delete(scopeKey)
            return next
          })
        }
      }
    )
  }, [
    candidateNames,
    confirm,
    discoveryTarget,
    mountedRef,
    onRemoved,
    removeDescription,
    resolvedTarget,
    runtimeTarget,
    scopeKey,
    setScopeResult,
    title
  ])

  return {
    supported,
    removing: Boolean(scopeKey && removingScopes.has(scopeKey)),
    result: (scopeKey && resultsByScope.get(scopeKey)) || null,
    dismissResult,
    remove
  }
}
