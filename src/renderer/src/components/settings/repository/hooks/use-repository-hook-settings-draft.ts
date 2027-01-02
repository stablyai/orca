import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  HookSettingsChange,
  RepoHookSettings
} from '#shared/workspace-setup/orca-yaml-hook-types'
import type { Repo } from '#shared/repository/repo-types'
import { applyHookSettingsChange } from '#shared/workspace-setup/repo-hook-settings-defaults'
import { windowCloseInFlight } from '@/app-shell/shutdown/window-close-request-coordinator'
import { useSaveBeforeWindowClose } from '@/app-shell/shutdown/use-save-before-window-close'
import {
  areHookSettingsDraftsEqual,
  getHookSettingsDraft,
  type HookSettingsPolicyDraft,
  type LocalHookName
} from './repository-hook-settings-draft'

export type UpdateHookSettings = (
  settings: RepoHookSettings,
  /** Only what was edited since the last save was sent. */
  change: HookSettingsChange
) => void | Promise<unknown>

export type ScriptSaveStatus = 'saving' | 'saved'
type ScriptSaveStatuses = Partial<Record<LocalHookName, ScriptSaveStatus>>

function withoutSaved({ setup, archive }: ScriptSaveStatuses): ScriptSaveStatuses {
  return {
    ...(setup === 'saving' && { setup }),
    ...(archive === 'saving' && { archive })
  }
}

/** The fields of `save` that no newer edit or save answers for. */
function ownFields(
  save: HookSettingsChange,
  newer: readonly HookSettingsChange[]
): HookSettingsChange {
  return Object.fromEntries(
    Object.entries(save).filter(([field]) => !newer.some((change) => field in change))
  )
}

export function useRepositoryHookSettingsDraft({
  repo,
  repoHostIdentity,
  onUpdateHookSettings,
  onSaveFailed,
  onSaved
}: {
  repo: Pick<Repo, 'hookSettings'>
  repoHostIdentity: string
  /** Resolves false when the save failed. */
  onUpdateHookSettings: UpdateHookSettings
  onSaveFailed?: (unsaved: HookSettingsChange) => void
  /** Leaves out scripts that were edited again since. */
  onSaved?: (saved: HookSettingsChange) => void
}): {
  hookSettingsDraft: RepoHookSettings
  scriptSaveStatus: ScriptSaveStatuses
  updateScriptDraft: (hookName: LocalHookName, nextScript: string) => void
  commitScriptDraft: () => void
  flushScriptDraftOnUnmount: (node: HTMLElement | null) => void
  updateHookSettingsPolicyDraft: (updates: HookSettingsPolicyDraft) => void
} {
  const [hookSettingsDraft, setHookSettingsDraft] = useState(() =>
    getHookSettingsDraft(repo.hookSettings)
  )
  const hookSettingsDraftRef = useRef(hookSettingsDraft)
  const unsavedChangeRef = useRef<HookSettingsChange>({})
  // In the order sent; each is shown over the stored settings until its own answer.
  const unansweredSavesRef = useRef<HookSettingsChange[]>([])
  const refusedOnCloseRef = useRef<symbol | null>(null)
  const [savesAnswered, setSavesAnswered] = useState(0)
  const localCommandsRepoIdentityRef = useRef(repoHostIdentity)
  const localCommandsDraftDirtyRef = useRef(false)
  const localCommandsAutosaveTimerRef = useRef<number | null>(null)
  const persistRef = useRef(onUpdateHookSettings)
  const lastPersistRef = useRef<void | Promise<unknown>>(undefined)
  const localCommandsPersistForRepoRef = useRef(onUpdateHookSettings)
  const onSaveFailedRef = useRef(onSaveFailed)
  const onSavedRef = useRef(onSaved)
  const [scriptSaveStatus, setScriptSaveStatus] = useState<ScriptSaveStatuses>({})

  useEffect(() => {
    persistRef.current = onUpdateHookSettings
    onSaveFailedRef.current = onSaveFailed
    onSavedRef.current = onSaved
    return () => {
      // A closed form can't know whether a reopened one has sent a newer save.
      onSavedRef.current = undefined
    }
  }, [onUpdateHookSettings, onSaveFailed, onSaved])

  useEffect(() => {
    if (scriptSaveStatus.setup !== 'saved' && scriptSaveStatus.archive !== 'saved') {
      return
    }
    const timer = window.setTimeout(() => setScriptSaveStatus(withoutSaved), 1500)
    return () => window.clearTimeout(timer)
  }, [scriptSaveStatus])

  const reportSave = useCallback((saving: void | Promise<unknown>, change: HookSettingsChange) => {
    const saves = unansweredSavesRef.current
    lastPersistRef.current = saving
    void Promise.resolve(saving)
      .catch(() => false)
      .then((answer) => {
        // An answered save, already reported, must not hold a later window close.
        if (lastPersistRef.current === saving) {
          lastPersistRef.current = undefined
        }
        const saved = answer !== false
        const isShownRepo = saves === unansweredSavesRef.current
        const newer = saves.splice(saves.indexOf(change)).slice(1)
        saves.push(...newer)
        const answered = ownFields(change, [
          ...newer,
          ...(isShownRepo ? [unsavedChangeRef.current] : [])
        ])
        if (!saved && Object.keys(answered).length > 0) {
          onSaveFailedRef.current?.(answered)
          refusedOnCloseRef.current = windowCloseInFlight()
        }
        if (!isShownRepo) {
          return
        }
        if (saved) {
          onSavedRef.current?.(answered)
        }
        setSavesAnswered((count) => count + 1)
        setScriptSaveStatus((shown) => ({
          ...shown,
          ...('setupScript' in answered && { setup: saved && shown.setup ? 'saved' : undefined }),
          ...('archiveScript' in answered && {
            archive: saved && shown.archive ? 'saved' : undefined
          })
        }))
      })
  }, [])

  const persistDraft = useCallback(
    (persist: UpdateHookSettings) => {
      const change = unsavedChangeRef.current
      unsavedChangeRef.current = {}
      localCommandsDraftDirtyRef.current = false
      unansweredSavesRef.current.push(change)
      reportSave(persist(hookSettingsDraftRef.current, change), change)
    },
    [reportSave]
  )

  const syncHookSettingsDraft = useCallback((stored: RepoHookSettings) => {
    const next = [...unansweredSavesRef.current, unsavedChangeRef.current].reduce(
      applyHookSettingsChange,
      stored
    )
    if (!areHookSettingsDraftsEqual(hookSettingsDraftRef.current, next)) {
      hookSettingsDraftRef.current = next
      setHookSettingsDraft(next)
    }
  }, [])

  const clearLocalCommandsAutosaveTimer = useCallback(() => {
    if (localCommandsAutosaveTimerRef.current !== null) {
      window.clearTimeout(localCommandsAutosaveTimerRef.current)
      localCommandsAutosaveTimerRef.current = null
    }
  }, [])

  const flushScriptDraft = useCallback(
    (persistHookSettings?: UpdateHookSettings) => {
      clearLocalCommandsAutosaveTimer()
      if (!localCommandsDraftDirtyRef.current) {
        return
      }
      persistDraft(persistHookSettings ?? persistRef.current)
    },
    [clearLocalCommandsAutosaveTimer, persistDraft]
  )

  const queueScriptDraftPersist = useCallback(() => {
    localCommandsDraftDirtyRef.current = true
    clearLocalCommandsAutosaveTimer()
    // Coalesce typing bursts because repository persistence may cross SSH.
    localCommandsAutosaveTimerRef.current = window.setTimeout(flushScriptDraft, 700)
  }, [clearLocalCommandsAutosaveTimer, flushScriptDraft])

  const updateScriptDraft = useCallback(
    (hookName: LocalHookName, nextScript: string) => {
      const current = hookSettingsDraftRef.current
      const next: RepoHookSettings = {
        ...current,
        scripts: { ...current.scripts, [hookName]: nextScript }
      }
      if (hookName === 'setup' && current.scripts.setup !== nextScript) {
        delete next.scripts.devcontainerCommands
      }
      hookSettingsDraftRef.current = next
      const field = hookName === 'setup' ? 'setupScript' : 'archiveScript'
      unsavedChangeRef.current[field] = nextScript
      setHookSettingsDraft(next)
      setScriptSaveStatus((shown) => ({ ...withoutSaved(shown), [hookName]: 'saving' }))
      queueScriptDraftPersist()
    },
    [queueScriptDraftPersist]
  )

  const commitScriptDraft = useCallback(() => flushScriptDraft(), [flushScriptDraft])
  useSaveBeforeWindowClose(hookSettingsDraft, async (automatic) => {
    flushScriptDraft()
    let earlier: HookSettingsChange = {}
    for (const save of unansweredSavesRef.current) {
      // Read only when sent; a closed window can't show that a save before it was refused.
      earlier = Object.assign(save, { ...earlier, ...save })
    }
    // Its message would close with the window, whichever guard was waiting when it came.
    const refused = (): boolean => !automatic && refusedOnCloseRef.current === windowCloseInFlight()
    const saved = !refused() && (await Promise.resolve(lastPersistRef.current).catch(() => false))
    // Nobody may be there to read why an update restart waits, so only a person's close stops.
    return automatic || (saved !== false && !refused())
  })
  const flushScriptDraftOnUnmount = useCallback(
    (node: HTMLElement | null): void => {
      if (node === null) {
        flushScriptDraft()
      }
    },
    [flushScriptDraft]
  )
  const updateHookSettingsPolicyDraft = useCallback(
    (updates: HookSettingsPolicyDraft) => {
      // Trust must only change on an explicit choice. Never retry it with a later script edit.
      if (updates.setupTrustPolicy !== undefined) {
        const change = { setupTrustPolicy: updates.setupTrustPolicy }
        const failed = onSaveFailedRef.current
        void Promise.resolve(
          persistRef.current({ ...hookSettingsDraftRef.current, ...change }, change)
        )
          .catch(() => false)
          .then((saved) => {
            if (saved === false) {
              failed?.(change)
            }
          })
        return
      }
      const next = { ...hookSettingsDraftRef.current, ...updates }
      hookSettingsDraftRef.current = next
      Object.assign(unsavedChangeRef.current, updates)
      setHookSettingsDraft(next)
      persistDraft(persistRef.current)
    },
    [persistDraft]
  )

  useEffect(() => {
    const next = getHookSettingsDraft(repo.hookSettings)
    if (localCommandsRepoIdentityRef.current === repoHostIdentity) {
      localCommandsPersistForRepoRef.current = onUpdateHookSettings
      syncHookSettingsDraft(next)
      return
    }
    flushScriptDraft(localCommandsPersistForRepoRef.current)
    localCommandsRepoIdentityRef.current = repoHostIdentity
    localCommandsPersistForRepoRef.current = onUpdateHookSettings
    unsavedChangeRef.current = {}
    unansweredSavesRef.current = []
    hookSettingsDraftRef.current = next
    setHookSettingsDraft(next)
  }, [
    flushScriptDraft,
    onUpdateHookSettings,
    repo.hookSettings,
    repoHostIdentity,
    savesAnswered,
    syncHookSettingsDraft
  ])

  return {
    hookSettingsDraft,
    scriptSaveStatus,
    updateScriptDraft,
    commitScriptDraft,
    flushScriptDraftOnUnmount,
    updateHookSettingsPolicyDraft
  }
}
