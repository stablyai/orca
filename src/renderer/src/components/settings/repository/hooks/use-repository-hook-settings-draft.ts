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

// One object per edit, so a save settles only the edits it carried, not a later one with equal text.
type HookSettingsEdit = { change: RepoHookSettingsChanges; isWaiting: boolean }
type HookSettingsEdits = Partial<Record<(typeof HOOK_SETTINGS_FIELDS)[number], HookSettingsEdit>>

const mergeEdits = (edits: readonly HookSettingsEdit[]): RepoHookSettingsChanges =>
  Object.assign({}, ...edits.map((edit) => edit.change))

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
  const editsRef = useRef<HookSettingsEdits>({})
  const localCommandsRepoIdentityRef = useRef(repoHostIdentity)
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

  const flushScriptDraft = useCallback(
    (persistHookSettings?: SaveHookSettings) => {
      clearLocalCommandsAutosaveTimer()
      const edits = editsRef.current
      const sent = HOOK_SETTINGS_FIELDS.flatMap((key) => {
        const edit = edits[key]
        return edit?.isWaiting ? [{ key, edit }] : []
      })
      if (sent.length === 0) {
        return
      }
      sent.forEach(({ edit }) => (edit.isWaiting = false))
      if (!keepsFailedChanges) {
        editsRef.current = {}
      }
      const persist = persistHookSettings ?? persistRef.current
      const save = async (): Promise<void> => {
        const changes = mergeEdits(sent.map(({ edit }) => edit))
        const saved = (await persist(hookSettingsDraftRef.current, changes)) !== false
        for (const { key, edit } of sent.filter((entry) => edits[entry.key] === entry.edit)) {
          if (saved) {
            delete edits[key]
          } else {
            edit.isWaiting = true
          }
        }
      }
      lastPersistRef.current = save()
    },
    [clearLocalCommandsAutosaveTimer, keepsFailedChanges]
  )

  const queueScriptDraftPersist = useCallback(() => {
    clearLocalCommandsAutosaveTimer()
    // Coalesce typing bursts because repository persistence may cross SSH.
    localCommandsAutosaveTimerRef.current = window.setTimeout(flushScriptDraft, 700)
  }, [clearLocalCommandsAutosaveTimer, flushScriptDraft])

  const updateScriptDraft = useCallback(
    (hookName: LocalHookName, nextScript: string) => {
      const change = { [hookName]: nextScript }
      editsRef.current[hookName] = { change, isWaiting: true }
      const next = applyHookSettingsChanges(hookSettingsDraftRef.current, change)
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
          editsRef.current[key] = { change: { [key]: changes[key] }, isWaiting: true }
        }
      }
      const next = { ...hookSettingsDraftRef.current, ...updates }
      hookSettingsDraftRef.current = next
      setHookSettingsDraft(next)
      flushScriptDraft()
    },
    [flushScriptDraft]
  )

  useEffect(() => {
    const next = getHookSettingsDraft(repo.hookSettings)
    if (localCommandsRepoIdentityRef.current === repoHostIdentity) {
      localCommandsPersistForRepoRef.current = onUpdateHookSettings
      syncHookSettingsDraft(
        applyHookSettingsChanges(next, mergeEdits(Object.values(editsRef.current)))
      )
      return
    }
    flushScriptDraft(localCommandsPersistForRepoRef.current)
    localCommandsRepoIdentityRef.current = repoHostIdentity
    localCommandsPersistForRepoRef.current = onUpdateHookSettings
    editsRef.current = {}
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
