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
import { projectGroupHookTrustKey } from '#shared/workspace-setup/hooks/workspace-hook-owner'
import { copyUnsavedHookScripts } from './copy-unsaved-hook-script'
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
  const target = ipcOrRuntimeTargetForHostId(hostId)
  for (let attempt = 0; attempt < 3; attempt++) {
    const result = await checkRuntimeGroupHooks(hostId, groupId, { background: true })
    const reported = getHookSettingsDraft(result.hookSettings)
    const rowIsCurrent = (): boolean => {
      const row = useAppStore
        .getState()
        .projectGroups.find((entry) => projectGroupMatchesOwnerHost(entry, groupId, hostId))
      return areHookSettingsDraftsEqual(getHookSettingsDraft(row?.hookSettings), reported)
    }
    if (rowIsCurrent()) {
      return result
    }
    await useAppStore.getState().fetchProjectGroups({
      runtimeEnvironmentId: target && runtimeTargetEnvironmentId(target),
      throwOnError: true
    })
    if (rowIsCurrent()) {
      return result
    }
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
      const answered = lastSave.current.then(async () => {
        const saved = await useAppStore
          .getState()
          .updateProjectGroup(group.id, change, { hostId })
          .catch(() => false)
        if (!saved) {
          const hookOwner = projectGroupHookTrustKey({ id: group.id, executionHostId: hostId })
          for (const options of copyUnsavedHookScripts(`${hostId}\0${hookOwner}`, change)) {
            toast.error(
              translate('sessionHistory.settings.saveError', 'Could not save. Try again.'),
              options
            )
          }
        }
        return saved
      })
      const save: Promise<void> = answered.then(async (saved) => {
        // A save queued behind this one settles for both.
        if (lastSave.current !== save) {
          return
        }
        if (!saved) {
          // The host may have stored it although its answer was lost.
          const current = await inspectCurrentGroup(group.id, hostId).catch(() => null)
          setInspection((shown) => current ?? (shown && { ...shown, status: 'error' }))
          setFailures((count) => count + 1)
        }
        setSaving(false)
      })
      lastSave.current = save
      setSaving(true)
      // A closing window waits for the answer, not for the inspection after a failure.
      return answered
    },
    [group.id, hostId]
  )
  return { hookSettings, inspection, saving, updateHookSettings }
}
