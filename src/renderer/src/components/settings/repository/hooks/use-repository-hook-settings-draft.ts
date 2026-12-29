import { useCallback, useEffect, useRef, useState } from 'react'
import type { RepoHookSettings } from '../../../../../../shared/workspace-setup/orca-yaml-hook-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { useSaveBeforeWindowClose } from '@/app-shell/shutdown/use-save-before-window-close'
import {
  areHookSettingsDraftsEqual,
  getHookSettingsDraft,
  type HookSettingsPolicyDraft,
  type LocalHookName
} from './repository-hook-settings-draft'

export type ScriptSaveStatus = 'saving' | 'saved'
type ScriptSaveStatuses = Partial<Record<LocalHookName, ScriptSaveStatus>>

function withoutSaved({ setup, archive }: ScriptSaveStatuses): ScriptSaveStatuses {
  return {
    ...(setup === 'saving' && { setup }),
    ...(archive === 'saving' && { archive })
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
  onUpdateHookSettings: (settings: RepoHookSettings) => void | Promise<unknown>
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
  const localCommandsRepoIdentityRef = useRef(repoHostIdentity)
  const localCommandsDraftDirtyRef = useRef(false)
  const localCommandsAutosaveTimerRef = useRef<number | null>(null)
  // Keep subsequent full-settings writes behind the policy save, including script autosaves.
  const pendingPolicy = useRef<Promise<RepoHookSettings['setupTrustPolicy']> | null>(null)
  const persist = useCallback(
    (settings: RepoHookSettings) => {
      const pending = pendingPolicy.current
      return pending
        ? pending.then((setupTrustPolicy) =>
            onUpdateHookSettings({ ...settings, setupTrustPolicy })
          )
        : onUpdateHookSettings(settings)
    },
    [onUpdateHookSettings]
  )
  const lastPersistRef = useRef<void | Promise<unknown>>(undefined)
  const persistRef = useRef(persist)
  const localCommandsPersistForRepoRef = useRef(persist)
  const onSaveFailedRef = useRef(onSaveFailed)
  const [scriptSaveStatus, setScriptSaveStatus] = useState<ScriptSaveStatuses>({})

  useEffect(() => {
    persistRef.current = persist
    onSaveFailedRef.current = onSaveFailed
  }, [persist, onSaveFailed])

  useEffect(() => {
    if (scriptSaveStatus.setup !== 'saved' && scriptSaveStatus.archive !== 'saved') {
      return
    }
    const timer = window.setTimeout(() => setScriptSaveStatus(withoutSaved), 1500)
    return () => window.clearTimeout(timer)
  }, [scriptSaveStatus])

  const reportSave = useCallback((saving: void | Promise<unknown>) => {
    lastPersistRef.current = saving
    void Promise.resolve(saving)
      .catch(() => false)
      .then((saved) => {
        // Every save carries the whole page, so a newer one also stands for this one.
        if (lastPersistRef.current !== saving || localCommandsDraftDirtyRef.current) {
          return
        }
        if (saved === false) {
          setScriptSaveStatus({})
          onSaveFailedRef.current?.()
          return
        }
        setScriptSaveStatus((shown) => ({
          ...(shown.setup && { setup: 'saved' }),
          ...(shown.archive && { archive: 'saved' })
        }))
      })
  }, [])

  const syncHookSettingsDraft = useCallback((next: RepoHookSettings) => {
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
    (persistHookSettings?: (settings: RepoHookSettings) => void | Promise<unknown>) => {
      clearLocalCommandsAutosaveTimer()
      if (!localCommandsDraftDirtyRef.current) {
        return
      }
      localCommandsDraftDirtyRef.current = false
      reportSave((persistHookSettings ?? persistRef.current)(hookSettingsDraftRef.current))
    },
    [clearLocalCommandsAutosaveTimer, reportSave]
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
      setHookSettingsDraft(next)
      localCommandsDraftDirtyRef.current = false
      if (updates.setupTrustPolicy === undefined) {
        reportSave(persistRef.current(next))
        return
      }
      const savedPolicy = repo.hookSettings?.setupTrustPolicy ?? 'always'
      const saving = Promise.resolve(onUpdateHookSettings(next))
      reportSave(saving)
      const pending = saving.then(
        (saved) => (saved === false ? savedPolicy : updates.setupTrustPolicy),
        () => savedPolicy
      )
      pendingPolicy.current = pending
      void pending.then((setupTrustPolicy) => {
        if (pendingPolicy.current === pending) {
          pendingPolicy.current = null
          syncHookSettingsDraft({ ...hookSettingsDraftRef.current, setupTrustPolicy })
        }
      })
    },
    [onUpdateHookSettings, repo.hookSettings, reportSave, syncHookSettingsDraft]
  )

  useEffect(() => {
    const next = getHookSettingsDraft(repo.hookSettings)
    if (localCommandsRepoIdentityRef.current === repoHostIdentity) {
      localCommandsPersistForRepoRef.current = persist
      if (!localCommandsDraftDirtyRef.current && !pendingPolicy.current) {
        syncHookSettingsDraft(next)
      }
      return
    }
    flushScriptDraft(localCommandsPersistForRepoRef.current)
    pendingPolicy.current = null
    localCommandsRepoIdentityRef.current = repoHostIdentity
    localCommandsPersistForRepoRef.current = persist
    hookSettingsDraftRef.current = next
    setHookSettingsDraft(next)
  }, [flushScriptDraft, persist, repo.hookSettings, repoHostIdentity, syncHookSettingsDraft])

  return {
    hookSettingsDraft,
    scriptSaveStatus,
    updateScriptDraft,
    commitScriptDraft,
    flushScriptDraftOnUnmount,
    updateHookSettingsPolicyDraft
  }
}
