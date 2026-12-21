import { useEffect } from 'react'
import { useAppStoreEntry, useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { recordedWorkspaceOwner } from '@/lib/workspace/ownership/recorded-workspace-owner'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { storageKey, readBook, saveBook } from './memory'
import { useHistoryTitles, bootstrapHistory } from './history-index'
import { observe, registerScope } from './observe'

export function useObserve(
  workspace: string | null | undefined,
  { tabId, sessionId: session }: { tabId: string; sessionId: string },
  {
    messages,
    submissions,
    isWorking: working
  }: {
    messages: Parameters<typeof observe>[3]
    submissions: Parameters<typeof observe>[4]
    isWorking: boolean
  }
) {
  const auth = useAppStoreKey('orcaProfileAuthStatus')
  const tab = useAppStoreEntry('unifiedTabsByWorktree', workspace ?? null, (tabs) =>
    tabs?.find((t) => t.id === tabId)
  )
  const host = useAppStoreFields(workspaceOwnerKeys, (s) =>
    workspace ? (tab?.executionHostId ?? recordedWorkspaceOwner(s, workspace)) : null
  )
  const titles = useHistoryTitles(workspace, host)
  const title =
    tab?.customLabel || tab?.aiVaultTitle?.title || tab?.generatedLabel || tab?.label || ''
  const name =
    auth?.activeProfileId && workspace && host && tab
      ? storageKey(
          auth.activeProfileId,
          auth.cloud?.userId ?? null,
          host,
          workspace,
          auth.signInOrigin
        )
      : null
  useEffect(() => (name ? registerScope(session, name) : undefined), [name, session])
  const lastUser = messages.findLast((m) => m.role === 'user')?.id
  const delivery = submissions.at(-1)?.dispatchState
  const titleStamp = JSON.stringify(titles)
  const tail = working ? null : messages.at(-1)?.id
  useEffect(() => {
    if (!name) {
      return
    }
    try {
      const raw = localStorage.getItem(name)
      const data = readBook(raw)
      if (data.paused) {
        return
      }
      bootstrapHistory(data, titles)
      observe(data, session, title, messages, submissions, working)
      if (JSON.stringify(data) !== raw) {
        saveBook(localStorage, name, raw, data)
        window.dispatchEvent(new CustomEvent('persistant-update', { detail: name }))
      }
    } catch {
      // Invalid or stale local records must never block chat or reset an existing book.
    }
    // Observe new user turns immediately, but not every streamed assistant token.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [name, session, title, titleStamp, lastUser, tail, working, delivery])
}
