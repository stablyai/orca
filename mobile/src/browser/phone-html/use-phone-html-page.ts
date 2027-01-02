import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AppState } from 'react-native'
import type { MobileBrowserTab } from '../../session/tabs/mobile-session-tabs'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useOptionalRouteCapability } from '../../worktree/execution-hosts/use-route-capability'
import { workspaceHtmlFileFromBrowserUrl, type BrowserTabWorkspace } from './workspace-html-page'
import { readWorkspaceHtml, readWorkspaceHtmlStamp } from './workspace-html-file-read'

// A phone may not watch files, and a local reload ends before the tab's loading state is published.
const CHANGE_CHECK_MS = 1500

// Kept past the pane, which unmounts on every tab switch.
const livePageIds = new Set<string>()

export type PhoneHtmlPage = {
  /** The phone draws this tab, so the computer streams nothing. */
  drawn: boolean
  /** Null until the file is read. */
  html: string | null
  live: boolean
  setLive: (live: boolean) => void
}

type ReadPage = { absolutePath: string; html: string | null }

// Only the last one, so a return from another tab draws at once without holding every file.
let lastRead: { pageId: string | null; page: ReadPage } | null = null

/** `phonePage`: a tab on a workspace HTML file, read and drawn on the phone; null for every other page. */
export function usePhoneHtmlPage({
  client,
  connected,
  tab,
  workspace,
  worktreeId
}: {
  client: RpcClient | null
  connected: boolean
  tab: MobileBrowserTab
  workspace: BrowserTabWorkspace | undefined
  worktreeId: string
}): { phonePage: PhoneHtmlPage | null; readAgain: () => void } {
  const pageId = tab.browserPageId
  const workspacePath = workspace?.path ?? null
  const workspaceHostId = workspace?.hostId ?? null
  const file = useMemo(
    () =>
      workspaceHtmlFileFromBrowserUrl(tab.url, { path: workspacePath, hostId: workspaceHostId }),
    [tab.url, workspaceHostId, workspacePath]
  )
  const taskFolders = useOptionalRouteCapability('mobile.task-folders.v1')
  const [live, setLiveState] = useState(() => pageId !== null && livePageIds.has(pageId))
  const [page, setPage] = useState<ReadPage | null>(() =>
    pageId !== null && lastRead?.pageId === pageId ? lastRead.page : null
  )
  const readRef = useRef<(() => Promise<void>) | null>(null)

  useEffect(() => {
    if (!client || !connected || !file || live) {
      return
    }
    const source = { client, worktreeId, file, taskFolders }
    let current = true
    let busy = false
    let again = false
    let stamp: string | null = null
    let unsettled: string | null = null
    const show = (html: string | null) => {
      const next = { absolutePath: file.absolutePath, html }
      lastRead = { pageId, page: next }
      setPage(next)
    }
    const read = async () => {
      again = true
      if (busy) {
        return
      }
      busy = true
      while (again && current) {
        again = false
        // Answered before the file is asked for, so a write in between is read again rather than missed.
        const asked = await readWorkspaceHtmlStamp(source).catch(() => null)
        try {
          const html = await readWorkspaceHtml(source, () => current)
          stamp = asked
          if (current) {
            show(html)
          }
        } catch {
          // An unanswered read says nothing about the file: keep what is shown, and the next check asks again.
          if (current && client.getState() === 'connected') {
            setPage((shown) =>
              shown?.absolutePath === file.absolutePath
                ? shown
                : { absolutePath: file.absolutePath, html: null }
            )
          }
        }
      }
      busy = false
    }
    const readIfChanged = async () => {
      if (busy || AppState.currentState !== 'active') {
        return
      }
      busy = true
      const next = await readWorkspaceHtmlStamp(source).catch(() => null)
      busy = false
      // Two checks must agree, so a file still being written is read once, when it is whole.
      const settled = next !== null && next !== stamp && next === unsettled
      unsettled = next
      if (current && (again || settled)) {
        void read()
      }
    }
    readRef.current = read
    void read()
    const timer = setInterval(() => void readIfChanged(), CHANGE_CHECK_MS)
    return () => {
      current = false
      readRef.current = null
      clearInterval(timer)
    }
  }, [client, connected, file, live, pageId, taskFolders, worktreeId])

  const readAgain = useCallback(() => void readRef.current?.(), [])

  const setLive = useCallback(
    (next: boolean) => {
      if (pageId !== null) {
        if (next) {
          livePageIds.add(pageId)
        } else {
          livePageIds.delete(pageId)
        }
      }
      setLiveState(next)
    },
    [pageId]
  )

  if (!file) {
    return { phonePage: null, readAgain }
  }
  const read = page?.absolutePath === file.absolutePath ? page : null
  const unreadable = read !== null && read.html === null
  return {
    phonePage: unreadable ? null : { drawn: !live, html: read?.html ?? null, live, setLive },
    readAgain
  }
}
