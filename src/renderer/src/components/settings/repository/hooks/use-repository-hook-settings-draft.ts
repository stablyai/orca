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

/** A script whose save failed, and the stored one it was meant to replace. */
type FailedScript = { text: string; over: string | undefined }
type FailedScripts = Partial<Record<LocalHookName, FailedScript>>

function withoutSaved({ setup, archive }: ScriptSaveStatuses): ScriptSaveStatuses {
  return {
    ...(setup === 'saving' && { setup }),
    ...(archive === 'saving' && { archive })
  }
}

/** A script stored since the failed save left is newer than the failed text. */
function withoutReplaced(
  { setup, archive }: FailedScripts,
  stored: RepoHookSettings['scripts']
): FailedScripts {
  return {
    ...(setup?.over === stored.setup && { setup }),
    ...(archive?.over === stored.archive && { archive })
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
  onSaveFailed
}: {
  repo: Pick<Repo, 'hookSettings'>
  repoHostIdentity: string
  /** Resolves false when the save failed. */
  onUpdateHookSettings: UpdateHookSettings
  onSaveFailed?: () => void
}): {
  hookSettingsDraft: RepoHookSettings
  /** What the script fields show: the draft, or a text whose save failed. */
  shownScripts: Record<LocalHookName, string | undefined>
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
  const localCommandsAutosaveTimerRef = useRef<number | null>(null)
  const persistRef = useRef(onUpdateHookSettings)
  const lastPersistRef = useRef<void | Promise<unknown>>(undefined)
  const localCommandsPersistForRepoRef = useRef(onUpdateHookSettings)
  const onSaveFailedRef = useRef(onSaveFailed)
  const [scriptSaveStatus, setScriptSaveStatus] = useState<ScriptSaveStatuses>({})
  // Only shown, never pending: nothing sends it until the owner edits it or picks a policy beside it.
  const [failedScripts, setFailedScripts] = useState<FailedScripts>({})
  const storedScripts = getHookSettingsDraft(repo.hookSettings).scripts
  const storedScriptsRef = useRef(storedScripts)

  useEffect(() => {
    persistRef.current = onUpdateHookSettings
    onSaveFailedRef.current = onSaveFailed
    storedScriptsRef.current = storedScripts
  }, [onUpdateHookSettings, onSaveFailed, storedScripts])

  useEffect(() => {
    if (scriptSaveStatus.setup !== 'saved' && scriptSaveStatus.archive !== 'saved') {
      return
    }
    const timer = window.setTimeout(() => setScriptSaveStatus(withoutSaved), 1500)
    return () => window.clearTimeout(timer)
  }, [scriptSaveStatus])

  const reportSave = useCallback((saving: void | Promise<unknown>, change: HookSettingsChange) => {
    const unsaved = unsavedChangeRef.current
    const over = storedScriptsRef.current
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
          setScriptSaveStatus({})
          const { setupScript, archiveScript } = change
          setFailedScripts((shown) =>
            withoutReplaced(
              {
                ...shown,
                ...(setupScript !== undefined && {
                  setup: { text: setupScript, over: over.setup }
                }),
                ...(archiveScript !== undefined && {
                  archive: { text: archiveScript, over: over.archive }
                })
              },
              storedScriptsRef.current
            )
          )
          onSaveFailedRef.current?.()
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
      setFailedScripts((shown) => ({ ...shown, [hookName]: undefined }))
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
  const failedSetup = failedScripts.setup?.text
  const failedArchive = failedScripts.archive?.text
  const updateHookSettingsPolicyDraft = useCallback(
    (updates: HookSettingsPolicyDraft) => {
      // Otherwise the policy could switch on the stored script while the field shows another.
      if (failedSetup !== undefined) {
        updateScriptDraft('setup', failedSetup)
      }
      if (failedArchive !== undefined) {
        updateScriptDraft('archive', failedArchive)
      }
      const next = { ...hookSettingsDraftRef.current, ...updates }
      hookSettingsDraftRef.current = next
      Object.assign(unsavedChangeRef.current, updates)
      setHookSettingsDraft(next)
      persistDraft(persistRef.current)
    },
    [failedSetup, failedArchive, persistDraft, updateScriptDraft]
  )

  useEffect(() => {
    const next = getHookSettingsDraft(repo.hookSettings)
    if (localCommandsRepoIdentityRef.current === repoHostIdentity) {
      localCommandsPersistForRepoRef.current = onUpdateHookSettings
      setFailedScripts((shown) => withoutReplaced(shown, next.scripts))
      if (!localCommandsDraftDirtyRef.current) {
        syncHookSettingsDraft(next)
      }
      return
    }
    flushScriptDraft(localCommandsPersistForRepoRef.current)
    localCommandsRepoIdentityRef.current = repoHostIdentity
    localCommandsPersistForRepoRef.current = onUpdateHookSettings
    unsavedChangeRef.current = {}
    hookSettingsDraftRef.current = next
    setHookSettingsDraft(next)
    setFailedScripts({})
  }, [
    flushScriptDraft,
    onUpdateHookSettings,
    repo.hookSettings,
    repoHostIdentity,
    syncHookSettingsDraft
  ])

  return {
    hookSettingsDraft,
    shownScripts: {
      setup: failedSetup ?? hookSettingsDraft.scripts.setup,
      archive: failedArchive ?? hookSettingsDraft.scripts.archive
    },
    scriptSaveStatus,
    updateScriptDraft,
    commitScriptDraft,
    flushScriptDraftOnUnmount,
    updateHookSettingsPolicyDraft
  }
}
