import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { skillDeleteNothingToDoLabel } from '@/components/skills/deletion/skill-delete-copy'
import { skillBackupHost } from '@/components/skills/freshness/skill-backup-location'
import { useMountedRef } from '@/hooks/useMountedRef'
import { translate } from '@/i18n/i18n'
import { ORCA_CLI_SKILL_NAME } from '@/lib/skills/installation/agent-feature-skill-names'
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
  buildBundledSkillRemoveConfirmationDescription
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

  const [supported, setSupported] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [result, setResult] = useState<SkillDeleteResult | null>(null)
  const runningRef = useRef(false)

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

  const dismissResult = useCallback(() => {
    setResult(null)
  }, [])

  const remove = useCallback(async (): Promise<boolean> => {
    if (runningRef.current || !runtimeTarget || candidateNames.length === 0) {
      return false
    }
    runningRef.current = true
    setRemoving(true)
    setResult(null)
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
      const actionable = plan.skills.filter((skill) => !skill.blocked)
      if (actionable.length === 0) {
        if (mountedRef.current) {
          setResult(blockedOnlyRemoveResult(plan))
        }
        toast.error(skillDeleteNothingToDoLabel(plan.skills.length))
        return false
      }
      const backupHost =
        runtimeTarget.kind === 'environment' ? skillBackupHost(resolvedTarget) : null
      const hostLabel = backupHost?.kind === 'remote' ? backupHost.name : null
      const removesOrcaCli =
        candidateNames.includes(ORCA_CLI_SKILL_NAME) ||
        actionable.some((skill) => skill.name.trim().toLowerCase() === ORCA_CLI_SKILL_NAME)
      const sharedNotice =
        removeDescription ??
        (removesOrcaCli
          ? translate(
              'auto.components.settings.AgentSkillSetupPanel.removeOrcaCliSharedNotice',
              'Removing orca-cli also removes agent instructions for Orca workspaces, terminals, embedded browser, and mobile emulators.'
            )
          : null)

      const confirmed = await confirm({
        title: translate(
          'auto.components.settings.AgentSkillSetupPanel.removeConfirmTitle',
          'Remove {{title}}?',
          { title }
        ),
        description: buildBundledSkillRemoveConfirmationDescription({
          plan,
          hostLabel,
          sharedNotice
        }),
        confirmLabel: translate(
          'auto.components.settings.AgentSkillSetupPanel.removeLabel',
          'Remove'
        ),
        confirmVariant: 'destructive',
        surface: 'security'
      })
      if (!confirmed) {
        return false
      }
      const outcome = await deleteSkillsOnRuntimeTarget(runtimeTarget, request)
      const deletedCount = outcome.skills.filter((skill) => skill.status === 'deleted').length
      const hasIncomplete = outcome.skills.some((skill) => skill.status !== 'deleted')
      if (mountedRef.current) {
        setResult(hasIncomplete ? outcome : null)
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
      return false
    } finally {
      runningRef.current = false
      if (mountedRef.current) {
        setRemoving(false)
      }
    }
  }, [
    candidateNames,
    confirm,
    discoveryTarget,
    mountedRef,
    onRemoved,
    removeDescription,
    resolvedTarget,
    runtimeTarget,
    title
  ])

  return {
    supported,
    removing,
    result,
    dismissResult,
    remove
  }
}
