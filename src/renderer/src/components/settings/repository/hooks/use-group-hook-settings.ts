import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import type { GroupHookCheckResult } from '#shared/project/groups/project-group-hooks'
import type { RepoHookSettings } from '#shared/workspace-setup/orca-yaml-hook-types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { checkRuntimeGroupHooks } from '@/runtime/repo-hooks/runtime-hooks-client'
import {
  ipcOrRuntimeTargetForHostId,
  runtimeTargetEnvironmentId
} from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import { getHookSettingsDraft } from './repository-hook-settings-draft'
import type { UpdateHookSettings } from './use-repository-hook-settings-draft'

/** A new object per failed save, because only that takes the draft back to what is stored. */
function storedHookSettings(
  hookSettings: ProjectGroup['hookSettings'],
  _failures: number
): RepoHookSettings {
  return getHookSettingsDraft(hookSettings)
}

/** A group's stored hook settings, with saves sent one after another. The inspection only tells about its orca.yaml. */
export function useGroupHookSettings(
  group: ProjectGroup,
  hostId: ExecutionHostId,
  support: { setup: boolean; pending: boolean }
): {
  hookSettings: RepoHookSettings
  inspection: GroupHookCheckResult | null
  saving: boolean
  updateHookSettings: UpdateHookSettings
} {
  const [inspection, setInspection] = useState<GroupHookCheckResult | null>(null)
  const lastSave = useRef<Promise<unknown>>(Promise.resolve())
  const [saving, setSaving] = useState(false)
  const [failures, setFailures] = useState(0)
  const hookSettings = useMemo(
    () => storedHookSettings(group.hookSettings, failures),
    [group.hookSettings, failures]
  )
  const canInspect = support.setup && (!support.pending || inspection !== null)
  useEffect(() => {
    if (!canInspect) {
      return
    }
    let cancelled = false
    void checkRuntimeGroupHooks(hostId, group.id, { background: true })
      .then((result) => {
        if (!cancelled) {
          setInspection(result)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [hostId, group.id, canInspect])
  // Stable, because the draft goes back to the stored settings whenever this changes.
  const updateHookSettings = useCallback<UpdateHookSettings>(
    (_settings, change) => {
      const save: Promise<boolean> = lastSave.current.then(async () => {
        const { updateProjectGroup, fetchProjectGroups } = useAppStore.getState()
        const saved = await updateProjectGroup(group.id, change, { hostId }).catch(() => false)
        if (!saved) {
          toast.error(translate('sessionHistory.settings.saveError', 'Could not save. Try again.'))
          // The host may have stored it although its answer was lost.
          const target = ipcOrRuntimeTargetForHostId(hostId)
          await (target &&
            fetchProjectGroups({ runtimeEnvironmentId: runtimeTargetEnvironmentId(target) }))
        }
        if (lastSave.current === save) {
          setSaving(false)
          setFailures((count) => (saved ? count : count + 1))
        }
        return saved
      })
      lastSave.current = save
      setSaving(true)
      return save
    },
    [group.id, hostId]
  )
  return { hookSettings, inspection, saving, updateHookSettings }
}
