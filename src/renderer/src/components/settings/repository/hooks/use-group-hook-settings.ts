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
import { projectGroupMatchesOwnerHost } from '@/store/project-groups/project-group-owner-routing'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import { areHookSettingsDraftsEqual, getHookSettingsDraft } from './repository-hook-settings-draft'
import type { UpdateHookSettings } from './use-repository-hook-settings-draft'

/** A new object per failed save, because only that takes the draft back to what is stored. */
function storedHookSettings(
  hookSettings: ProjectGroup['hookSettings'],
  _failures: number
): RepoHookSettings {
  return getHookSettingsDraft(hookSettings)
}

/** Inspects the group once its row holds the settings the host reports; a row can lag seconds behind a paired host. */
async function inspectCurrentGroup(
  groupId: string,
  hostId: ExecutionHostId
): Promise<GroupHookCheckResult> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const result = await checkRuntimeGroupHooks(hostId, groupId, { background: true })
    const { projectGroups, fetchProjectGroups } = useAppStore.getState()
    const row = projectGroups.find((entry) => projectGroupMatchesOwnerHost(entry, groupId, hostId))
    if (
      areHookSettingsDraftsEqual(
        getHookSettingsDraft(row?.hookSettings),
        getHookSettingsDraft(result.hookSettings)
      )
    ) {
      return result
    }
    const target = ipcOrRuntimeTargetForHostId(hostId)
    await fetchProjectGroups({
      runtimeEnvironmentId: target && runtimeTargetEnvironmentId(target),
      throwOnError: true
    })
  }
  throw new Error('The group kept changing while it was read.')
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
    void inspectCurrentGroup(group.id, hostId)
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
        const saved = await useAppStore
          .getState()
          .updateProjectGroup(group.id, change, { hostId })
          .catch(() => false)
        if (!saved) {
          toast.error(translate('sessionHistory.settings.saveError', 'Could not save. Try again.'))
        }
        // A save queued behind this one settles for both.
        if (lastSave.current !== save) {
          return saved
        }
        if (!saved) {
          // The host may have stored it although its answer was lost.
          const current = await inspectCurrentGroup(group.id, hostId).catch(() => null)
          setInspection((shown) => current ?? (shown && { ...shown, status: 'error' }))
          setFailures((count) => count + 1)
        }
        setSaving(false)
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
