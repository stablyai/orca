import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  HookSettingsChange,
  RepoHookSettings
} from '#shared/workspace-setup/orca-yaml-hook-types'
import type { Repo } from '#shared/repository/repo-types'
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

function withScripts(
  settings: RepoHookSettings,
  { setupScript, archiveScript }: HookSettingsChange
): RepoHookSettings {
  const scripts = {
    ...settings.scripts,
    ...(setupScript !== undefined && { setup: setupScript }),
    ...(archiveScript !== undefined && { archive: archiveScript })
  }
  if (scripts.setup !== settings.scripts.setup) {
    delete scripts.devcontainerCommands
  }
  return { ...settings, scripts }
}

export function useRepositoryHookSettingsDraft({
  repo,
  repoHostIdentity,
  onUpdateHookSettings,
  onSaveFailed
}: {
  repo: Pick<Repo, 'hookSettings'>
  repoHostIdentity: string
  /** Resolves false when the save failed. */
  onUpdateHookSettings: UpdateHookSettings
  onSaveFailed?: () => void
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
  const localCommandsRepoIdentityRef = useRef(repoHostIdentity)
  const localCommandsDraftDirtyRef = useRef(false)
  const scriptSaveFailedRef = useRef(false)
  const hidesStoredScriptRef = useRef(false)
  const [hiddenScriptReads, setHiddenScriptReads] = useState(0)
  const localCommandsAutosaveTimerRef = useRef<number | null>(null)
  const persistRef = useRef(onUpdateHookSettings)
  const lastPersistRef = useRef<void | Promise<unknown>>(undefined)
  const localCommandsPersistForRepoRef = useRef(onUpdateHookSettings)
  const onSaveFailedRef = useRef(onSaveFailed)
  const [scriptSaveStatus, setScriptSaveStatus] = useState<ScriptSaveStatuses>({})

  useEffect(() => {
    persistRef.current = onUpdateHookSettings
    onSaveFailedRef.current = onSaveFailed
  }, [onUpdateHookSettings, onSaveFailed])

  useEffect(() => {
    if (scriptSaveStatus.setup !== 'saved' && scriptSaveStatus.archive !== 'saved') {
      return
    }
    const timer = window.setTimeout(() => setScriptSaveStatus(withoutSaved), 1500)
    return () => window.clearTimeout(timer)
  }, [scriptSaveStatus])

  const reportSave = useCallback((saving: void | Promise<unknown>, change: HookSettingsChange) => {
    const unsaved = unsavedChangeRef.current
    lastPersistRef.current = saving
    void Promise.resolve(saving)
      .catch(() => false)
      .then((saved) => {
        // A newer save carries whatever was still unsaved, so it also stands for this one.
        if (lastPersistRef.current !== saving) {
          return
        }
        if (saved !== false) {
          forgetSaved(unsaved, change)
        }
        if (localCommandsDraftDirtyRef.current) {
          return
        }
        if (saved === false) {
          scriptSaveFailedRef.current =
            unsaved.setupScript !== undefined || unsaved.archiveScript !== undefined
          setScriptSaveStatus({})
          onSaveFailedRef.current?.()
          return
        }
        if (hidesStoredScriptRef.current) {
          // Read after a render, so this save's own answer is in the stored settings.
          setHiddenScriptReads((reads) => reads + 1)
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
      if (scriptSaveFailedRef.current) {
        scriptSaveFailedRef.current = false
        setScriptSaveStatus({
          ...(change.setupScript !== undefined && { setup: 'saving' }),
          ...(change.archiveScript !== undefined && { archive: 'saving' })
        })
      }
      reportSave(persist(hookSettingsDraftRef.current, change), change)
    },
    [reportSave]
  )

  const syncHookSettingsDraft = useCallback((stored: RepoHookSettings) => {
    // A failed save reads the stored settings back, which must not replace typed scripts.
    // Changed in place: a running save crosses off what it saved in this same object.
    const unsaved = unsavedChangeRef.current
    delete unsaved.setupRunPolicy
    delete unsaved.setupAgentStartupPolicy
    delete unsaved.commandSourcePolicy
    const next = withScripts(stored, unsaved)
    hidesStoredScriptRef.current =
      next.scripts.setup !== stored.scripts.setup || next.scripts.archive !== stored.scripts.archive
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
      if (!localCommandsDraftDirtyRef.current && !scriptSaveFailedRef.current) {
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
  useSaveBeforeWindowClose(hookSettingsDraft, async () => {
    flushScriptDraft()
    await lastPersistRef.current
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
        syncHookSettingsDraft(next)
      }
      return
    }
    flushScriptDraft(localCommandsPersistForRepoRef.current)
    localCommandsRepoIdentityRef.current = repoHostIdentity
    localCommandsPersistForRepoRef.current = onUpdateHookSettings
    unsavedChangeRef.current = {}
    hidesStoredScriptRef.current = false
    hookSettingsDraftRef.current = next
    setHookSettingsDraft(next)
  }, [
    flushScriptDraft,
    hiddenScriptReads,
    onUpdateHookSettings,
    repo.hookSettings,
    repoHostIdentity,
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
