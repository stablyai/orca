import { useEffect, useRef, useState, type RefObject } from 'react'
import { toast } from 'sonner'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import type { GroupHookCheckResult } from '#shared/project/groups/project-group-hooks'
import { applyHookSettingsChange } from '#shared/workspace-setup/repo-hook-settings-defaults'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { projectGroupMatchesOwnerHost } from '@/store/project-groups/project-group-owner-routing'
import { checkRuntimeGroupHooks } from '@/runtime/repo-hooks/runtime-hooks-client'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import type { UpdateHookSettings } from './use-repository-hook-settings-draft'

/** A group's hook settings as its host reports them, with saves sent one after another. */
export function useGroupHookSettings(
  group: ProjectGroup,
  hostId: ExecutionHostId,
  support: { setup: boolean; pending: boolean }
): {
  inspection: GroupHookCheckResult | null
  saving: boolean
  /** Its element tells a save whether the editor is still shown. */
  fieldset: RefObject<HTMLFieldSetElement | null>
  updateHookSettings: UpdateHookSettings
} {
  const t = useTranslate()
  const [inspection, setInspection] = useState<GroupHookCheckResult | null>(null)
  const confirmedInspection = useRef<GroupHookCheckResult | null>(null)
  const pendingSave = useRef<Promise<boolean> | null>(null)
  const [saving, setSaving] = useState(false)
  const fieldset = useRef<HTMLFieldSetElement>(null)
  const canInspect = support.setup && (!support.pending || inspection !== null)
  useEffect(() => {
    if (!canInspect) {
      return
    }
    let cancelled = false
    void checkRuntimeGroupHooks(hostId, group.id, { background: true })
      .then((result) => {
        if (!cancelled) {
          confirmedInspection.current = result
          setInspection(result)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [hostId, group.id, canInspect])
  const updateHookSettings: UpdateHookSettings = (change) => {
    if (!inspection || inspection.unavailable || inspection.status === 'error') {
      return Promise.resolve(false)
    }
    if (fieldset.current) {
      setSaving(true)
    }
    // A blur/autosave may already be accepted before the pending fieldset renders.
    const save: Promise<boolean> = (pendingSave.current ?? Promise.resolve()).then(async () => {
      const previous = confirmedInspection.current
      if (!previous) {
        return false
      }
      let saved = false
      try {
        saved = await useAppStore.getState().updateProjectGroup(group.id, change, { hostId })
      } catch {
        // A rejected endpoint reply still needs the same owner reconciliation as false.
      }
      if (saved) {
        // The host's answer, which also holds what others saved while this page was open.
        const row = useAppStore
          .getState()
          .projectGroups.find((entry) => projectGroupMatchesOwnerHost(entry, group.id, hostId))
        confirmedInspection.current = {
          ...previous,
          hookSettings: row?.hookSettings ?? applyHookSettingsChange(previous.hookSettings, change),
          status: 'ok'
        }
      } else {
        if (fieldset.current) {
          try {
            const current = await checkRuntimeGroupHooks(hostId, group.id, { background: true })
            // An unread host keeps the last settings, so the typed script can still be saved again.
            if (current.status !== 'error' && !current.unavailable) {
              confirmedInspection.current = current
            }
          } catch {
            // As above.
          }
        }
        toast.error(t('sessionHistory.settings.saveError', 'Could not save. Try again.'))
      }
      if (fieldset.current) {
        setInspection(confirmedInspection.current)
      }
      return saved
    })
    pendingSave.current = save
    void save.finally(() => {
      if (pendingSave.current === save) {
        pendingSave.current = null
        if (fieldset.current) {
          setSaving(false)
        }
      }
    })
    return save
  }
  return { inspection, saving, fieldset, updateHookSettings }
}
