import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  HookSettingsChange,
  RepoHookSettings
} from '#shared/workspace-setup/orca-yaml-hook-types'
import type { Repo } from '#shared/repository/repo-types'
import { applyHookSettingsChange } from '#shared/workspace-setup/repo-hook-settings-defaults'
import { useSaveBeforeWindowClose } from '@/app-shell/shutdown/use-save-before-window-close'
import {
  areHookSettingsDraftsEqual,
  getHookSettingsDraft,
  type HookSettingsPolicyDraft,
  type LocalHookName
} from './repository-hook-settings-draft'

export type UpdateHookSettings = (
  settings: RepoHookSettings,
  /** Only what was edited and not confirmed as saved. */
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

/** Keeps an edit made while the save was on its way. */
function forgetSaved(unsaved: HookSettingsChange, saved: HookSettingsChange): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a copy of the unsaved change, which only typed fields are written to.
  for (const field of Object.keys(saved) as (keyof HookSettingsChange)[]) {
    if (unsaved[field] === saved[field]) {
      delete unsaved[field]
    }
  }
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
  // Shown over the stored settings until the last save is answered.
  const unansweredChangeRef = useRef<HookSettingsChange>({})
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
    const unsaved = unsavedChangeRef.current
    const owner = localCommandsRepoIdentityRef.current
    lastPersistRef.current = saving
    void Promise.resolve(saving)
      .catch(() => false)
      .then((saved) => {
        // A newer save carries whatever was still unsaved, so it also stands for this one.
        if (lastPersistRef.current !== saving) {
          return
        }
        // An answered save, already reported, must not hold a later window close.
        lastPersistRef.current = undefined
        unansweredChangeRef.current = {}
        if (saved !== false) {
          forgetSaved(unsaved, change)
          setSavesAnswered((count) => count + 1)
          const { setupScript, archiveScript } = unsavedChangeRef.current
          if (owner === localCommandsRepoIdentityRef.current) {
            onSavedRef.current?.({
              ...(setupScript === undefined && { setupScript: change.setupScript }),
              ...(archiveScript === undefined && { archiveScript: change.archiveScript })
            })
          }
        }
        if (localCommandsDraftDirtyRef.current) {
          return
        }
        if (saved === false) {
          setScriptSaveStatus({})
          onSaveFailedRef.current?.(change)
          return
        }
        setScriptSaveStatus((shown) => ({
          ...(shown.setup && { setup: 'saved' }),
          ...(shown.archive && { archive: 'saved' })
        }))
      })
  }, [])

  const persistDraft = useCallback(
    (persist: UpdateHookSettings) => {
      const change = { ...unsavedChangeRef.current }
      localCommandsDraftDirtyRef.current = false
      Object.assign(unansweredChangeRef.current, change)
      reportSave(persist(hookSettingsDraftRef.current, change), change)
    },
    [reportSave]
  )

  const syncHookSettingsDraft = useCallback((next: RepoHookSettings) => {
    unsavedChangeRef.current = {}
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
    const saved = await Promise.resolve(lastPersistRef.current).catch(() => false)
    // Nobody may be there to read why an update restart waits, so only a person's close stops.
    return automatic || saved !== false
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
      if (!localCommandsDraftDirtyRef.current) {
        syncHookSettingsDraft(applyHookSettingsChange(next, unansweredChangeRef.current))
      }
      return
    }
    flushScriptDraft(localCommandsPersistForRepoRef.current)
    localCommandsRepoIdentityRef.current = repoHostIdentity
    localCommandsPersistForRepoRef.current = onUpdateHookSettings
    unsavedChangeRef.current = {}
    unansweredChangeRef.current = {}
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
