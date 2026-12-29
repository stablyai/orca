import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  RepoHookSettings,
  RepoHookSettingsChanges
} from '../../../../../../shared/workspace-setup/orca-yaml-hook-types'
import { applyHookSettingsChanges } from '#shared/workspace-setup/repo-hook-settings-defaults'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { useSaveBeforeWindowClose } from '@/app-shell/shutdown/use-save-before-window-close'
import {
  areHookSettingsDraftsEqual,
  getHookSettingsDraft,
  type HookSettingsPolicyDraft,
  type LocalHookName
} from './repository-hook-settings-draft'

const HOOK_SETTINGS_FIELDS = [
  'setup',
  'archive',
  'setupRunPolicy',
  'setupAgentStartupPolicy',
  'commandSourcePolicy'
] as const satisfies readonly (keyof RepoHookSettingsChanges)[]

// One object per edit, so a save confirms only the edits it carried, not a later one with equal text.
type HookSettingsEdits = Partial<
  Record<(typeof HOOK_SETTINGS_FIELDS)[number], RepoHookSettingsChanges>
>

const mergeEdits = (edits: HookSettingsEdits): RepoHookSettingsChanges =>
  Object.assign({}, ...Object.values(edits))

/** Resolves false when the save failed. */
export type SaveHookSettings = (
  settings: RepoHookSettings,
  changes: RepoHookSettingsChanges
) => void | Promise<unknown>

export function useRepositoryHookSettingsDraft({
  repo,
  repoHostIdentity,
  onUpdateHookSettings,
  keepsFailedChanges
}: {
  repo: Pick<Repo, 'hookSettings'>
  repoHostIdentity: string
  onUpdateHookSettings: SaveHookSettings
  keepsFailedChanges: boolean
}): {
  hookSettingsDraft: RepoHookSettings
  updateScriptDraft: (hookName: LocalHookName, nextScript: string) => void
  commitScriptDraft: () => void
  flushScriptDraftOnUnmount: (node: HTMLElement | null) => void
  updateHookSettingsPolicyDraft: (updates: HookSettingsPolicyDraft) => void
} {
  const [hookSettingsDraft, setHookSettingsDraft] = useState(() =>
    getHookSettingsDraft(repo.hookSettings)
  )
  const hookSettingsDraftRef = useRef(hookSettingsDraft)
  // Edits the host has not confirmed yet.
  const unsavedRef = useRef<HookSettingsEdits>({})
  const localCommandsRepoIdentityRef = useRef(repoHostIdentity)
  const localCommandsDraftDirtyRef = useRef(false)
  const localCommandsAutosaveTimerRef = useRef<number | null>(null)
  const persistRef = useRef(onUpdateHookSettings)
  const lastPersistRef = useRef<void | Promise<unknown>>(undefined)
  const localCommandsPersistForRepoRef = useRef(onUpdateHookSettings)

  useEffect(() => {
    persistRef.current = onUpdateHookSettings
  }, [onUpdateHookSettings])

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

  const persistDraft = useCallback(
    async (persistHookSettings: SaveHookSettings) => {
      localCommandsDraftDirtyRef.current = false
      const unsaved = unsavedRef.current
      const sent = { ...unsaved }
      if (!keepsFailedChanges) {
        unsavedRef.current = {}
      }
      if ((await persistHookSettings(hookSettingsDraftRef.current, mergeEdits(sent))) !== false) {
        // An edit made meanwhile stays unsaved.
        for (const key of HOOK_SETTINGS_FIELDS) {
          if (unsaved[key] === sent[key]) {
            delete unsaved[key]
          }
        }
      } else if (unsavedRef.current === unsaved) {
        localCommandsDraftDirtyRef.current = true
      }
    },
    [keepsFailedChanges]
  )

  const flushScriptDraft = useCallback(
    (persistHookSettings?: SaveHookSettings) => {
      clearLocalCommandsAutosaveTimer()
      if (!localCommandsDraftDirtyRef.current) {
        return
      }
      lastPersistRef.current = persistDraft(persistHookSettings ?? persistRef.current)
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
      const edit = { [hookName]: nextScript }
      unsavedRef.current[hookName] = edit
      const next = applyHookSettingsChanges(hookSettingsDraftRef.current, edit)
      hookSettingsDraftRef.current = next
      setHookSettingsDraft(next)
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
      const changes: RepoHookSettingsChanges = updates
      for (const key of HOOK_SETTINGS_FIELDS) {
        if (key in changes) {
          unsavedRef.current[key] = { [key]: changes[key] }
        }
      }
      const next = { ...hookSettingsDraftRef.current, ...updates }
      hookSettingsDraftRef.current = next
      setHookSettingsDraft(next)
      lastPersistRef.current = persistDraft(persistRef.current)
    },
    [persistDraft]
  )

  useEffect(() => {
    const next = getHookSettingsDraft(repo.hookSettings)
    if (localCommandsRepoIdentityRef.current === repoHostIdentity) {
      localCommandsPersistForRepoRef.current = onUpdateHookSettings
      syncHookSettingsDraft(applyHookSettingsChanges(next, mergeEdits(unsavedRef.current)))
      return
    }
    flushScriptDraft(localCommandsPersistForRepoRef.current)
    localCommandsRepoIdentityRef.current = repoHostIdentity
    localCommandsPersistForRepoRef.current = onUpdateHookSettings
    unsavedRef.current = {}
    localCommandsDraftDirtyRef.current = false
    hookSettingsDraftRef.current = next
    setHookSettingsDraft(next)
  }, [
    flushScriptDraft,
    onUpdateHookSettings,
    repo.hookSettings,
    repoHostIdentity,
    syncHookSettingsDraft
  ])

  return {
    hookSettingsDraft,
    updateScriptDraft,
    commitScriptDraft,
    flushScriptDraftOnUnmount,
    updateHookSettingsPolicyDraft
  }
}
