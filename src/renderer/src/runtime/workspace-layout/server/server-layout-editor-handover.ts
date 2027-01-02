// Hand desktop-only editors and browser tabs to server main before gating frame drawing; server-only frames would otherwise drop them.
// Restored editors still named by their pre-server owner are re-owned first: frames name the server's file by its own id and would drop the window's draft.

import {
  desktopOnlyBrowserHandovers,
  type DesktopTabHandover
} from './server-layout-browser-handover'
import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import { readBrowserClientHostId } from '../../browser/client-hosting/browser-client-host-identity'
import type { AppState } from '@/store/types'
import { editorTabContent } from '@/store/slices/editor/tabs/editor-tab-open-through-layout-owner'
import { isEditorTabContentType } from '@/store/slices/editor/tabs/editor-tab-content-type'
import { isRowlessEditorView } from '#shared/workspace-layout/published-layout/session-tabs-rowless-tabs'
import type { PublishedWorkspaceLayout } from '#shared/workspace-layout/published-layout/workspace-layout-published'
import type { LayoutApplyReply } from '#shared/workspace-layout/workspace-layout-command-types'
import { sendToServerMain, type WindowLayoutCommand } from '../commands/layout-apply-send'
import { serverEditorOpen } from './server-layout-apply'
import { closeWebRuntimeSessionTab } from '../../web-session-tabs-sync/actions/web-runtime-session-tab-lifecycle'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { RuntimeWorkspaceFileRoute } from '@/lib/files/access/runtime-workspace-file-route'
import { unsavedTextOfTab } from './held-draft-entries'
import { restoredEditorReowns } from './server-layout-restored-editors'
import { migrateRestoredEditorFileOwner } from '@/lib/editor/file-operations/migrate-restored-editor-file-owner'

type EditorOpen = Extract<WindowLayoutCommand, { type: 'openEditorTab' }>
type HandedOver = Pick<DesktopTabHandover, 'tabId' | 'entityId' | 'closesByLayout'>

/** Sends each command once the one before was applied; answers with the first refusal, else the last reply. */
function sendInOrder(
  environmentId: string,
  key: string,
  commands: readonly WindowLayoutCommand[],
  answer: (reply: LayoutApplyReply | null) => void
): void {
  const [command, ...rest] = commands
  if (!command) {
    return
  }
  sendToServerMain(environmentId, key, command, (reply) =>
    reply?.ok && rest.length > 0 ? sendInOrder(environmentId, key, rest, answer) : answer(reply)
  )
}

/** Closes a handed-over tab on the server; true when it is gone there. */
function closeServerTab(environmentId: string, key: string, tab: HandedOver): Promise<boolean> {
  if (!tab.closesByLayout) {
    return closeWebRuntimeSessionTab({
      worktreeId: key,
      tabId: tab.tabId,
      environmentId,
      reason: 'user'
    }).then((outcome) => outcome !== 'failed')
  }
  return new Promise((resolve) =>
    sendToServerMain(environmentId, key, { type: 'closeTabs', tabIds: [tab.tabId] }, (reply) =>
      resolve(reply?.ok === true || reply?.code === 'tab_not_found')
    )
  )
}

/** This desktop's editor tabs and own browser tabs, as server writes. */
function desktopOnlyHandovers(
  state: AppState,
  key: string,
  layout: PublishedWorkspaceLayout | undefined,
  environmentId: string,
  ownPairedDeviceId: string | null,
  otherHosts: Set<string> | null
): DesktopTabHandover[] {
  const editors = desktopOnlyEditorOpens(state, key, layout, environmentId, otherHosts).map(
    (open) => ({
      tabId: open.tabId,
      entityId: open.fileId,
      commands: [serverEditorOpen(key, open)],
      closesByLayout: isRowlessEditorView(open.contentType, open.view)
    })
  )
  if (!otherHosts) {
    return editors
  }
  return [
    ...editors,
    ...desktopOnlyBrowserHandovers(state, key, layout, readBrowserClientHostId(), ownPairedDeviceId)
  ]
}

/** One server stream's hand-overs; a new stream starts with none. */
export type ServerEditorHandover = {
  /** Before a host switch, the outgoing server only takes its own editors. */
  admits: (key: string, scope?: 'workspace' | 'owned-editors') => boolean
  /** Its tabs are handed over, with an answer still to come. */
  isWaiting: (key: string) => boolean
  /** Asked before and kept on the mirror, with no answer still to come. */
  keepsOnMirror: (key: string) => boolean
  /** Closing or moving a file waiting on its owner may free the gate. */
  waitsOnFiles: () => boolean
  waitsOnBrowserTabs: () => boolean
  /** True while any workspace still has pending desktop-only tab handovers, reowns, or refusals. */
  hasPending: () => boolean
  /** The stream is gone: answers still to come change nothing. */
  close: () => void
}

/**
 * The editor tabs the window shows in a workspace that the server's layout does not list, as
 * opens under their own ids, in tab order. A file the mirror drew from the server is the server's.
 */
function desktopOnlyEditorOpens(
  state: AppState,
  key: string,
  layout: PublishedWorkspaceLayout | undefined,
  environmentId: string,
  otherHosts: Set<string> | null
): EditorOpen[] {
  const listed = new Set(layout?.tabs.map((tab) => tab.id))
  const tabs = new Map((state.unifiedTabsByWorktree[key] ?? []).map((tab) => [tab.id, tab]))
  const order = new Set((state.groupsByWorktree[key] ?? []).flatMap((group) => group.tabOrder))
  return [...order].flatMap((tabId) => {
    const tab = tabs.get(tabId)
    if (!tab || !isEditorTabContentType(tab.contentType)) {
      return []
    }
    const file = state.openFiles.find((open) => open.id === tab.entityId && open.worktreeId === key)
    if (!file || file.mirroredFromRuntimeSession === true) {
      return []
    }
    if (file.runtimeEnvironmentId && file.runtimeEnvironmentId !== environmentId) {
      otherHosts?.add(file.runtimeEnvironmentId)
      return []
    }
    // When yielding to another host, only send files explicitly owned here.
    if (listed.has(tab.id) || (!otherHosts && !file.runtimeEnvironmentId)) {
      return []
    }
    // The server had this tab and lists it no more: another client closed it. Unsaved text keeps it.
    if (tab.serverEntityId === tab.entityId && unsavedTextOfTab(state, file) === undefined) {
      return []
    }
    return [
      {
        type: 'openEditorTab',
        tabId: tab.id,
        fileId: tab.entityId,
        contentType: tab.contentType,
        ...editorTabContent(file),
        // A group only this desktop drew is not the server's: its main then places the tab itself.
        ...(layout?.groups.some((group) => group.id === tab.groupId)
          ? { groupId: tab.groupId }
          : {}),
        ...(tab.isPreview ? { preview: true } : {}),
        createdAt: tab.createdAt
      }
    ]
  })
}

/** Whether the window still shows the tab with this desktop's own file, not a mirror's copy. */
function showsDesktopTab(
  state: AppState,
  key: string,
  open: Pick<DesktopTabHandover, 'tabId' | 'entityId'>
): boolean {
  return (state.unifiedTabsByWorktree[key] ?? []).some(
    (tab) => tab.id === open.tabId && tab.entityId === open.entityId
  )
}

const MAX_CONCURRENT_HANDOVERS = 4

/** Hand over desktop-only editors before gating. Idempotent reopen succeeds; any refusal (including tab_exists) or failed call retains mirror drawing for this stream. Tabs closed meanwhile must close on server before gating or frames resurrect them. */
export function createServerEditorHandover(options: {
  environmentId: string
  getState: () => AppState
  keepEditors?: (environmentId: string, key: string) => boolean
  pairedDeviceId?: () => string | null
  serverLayout: (key: string) => PublishedWorkspaceLayout | undefined
  /** A workspace's hand-overs all answered: it may gate now. */
  onAnswered: () => void
}): ServerEditorHandover {
  /** Per workspace: each handed-over tab, by its id. */
  const handedOver = new Map<string, Map<string, HandedOver>>()
  const waiting = new Map<string, number>()
  const notGateable = new Set<string>()
  const refusedBrowsers = new Map<string, Set<string>>()
  /** A file's route or its owning server is not ready to take it yet. */
  const awaitingRoute = new Set<string>()
  const slots = new PrioritySemaphore(MAX_CONCURRENT_HANDOVERS)
  const abort = new AbortController()
  let closed = false

  const answered = (key: string): void => {
    const left = (waiting.get(key) ?? 1) - 1
    if (left > 0) {
      waiting.set(key, left)
      return
    }
    waiting.delete(key)
    options.onAnswered()
  }

  /** The server holds a tab the user closed meanwhile: its close goes there too. */
  const closeOnServer = (key: string, tab: HandedOver): void => {
    void closeServerTab(options.environmentId, key, tab).then((ok) => {
      if (closed) {
        return
      }
      if (!ok) {
        // A gate now would draw the server's copy back; an undelivered close replays meanwhile.
        console.warn('[layout-owner] a closed tab could not be closed on the server')
        notGateable.add(key)
      }
      answered(key)
    })
  }

  const answer =
    (key: string, open: DesktopTabHandover) =>
    (reply: LayoutApplyReply | null): void => {
      if (closed) {
        return
      }
      if (reply?.ok && !showsDesktopTab(options.getState(), key, open)) {
        closeOnServer(key, open)
        return
      }
      if (reply?.ok) {
        const tabs = handedOver.get(key) ?? new Map<string, HandedOver>()
        handedOver.set(key, tabs.set(open.tabId, open))
      } else {
        console.warn('[layout-owner] a tab stays on this desktop:', reply?.code ?? 'call_failed')
        const first = open.commands[0]
        if (first?.type === 'openBrowserTab' || first?.type === 'openBrowserPage') {
          const refused = refusedBrowsers.get(key) ?? new Set<string>()
          refusedBrowsers.set(key, refused.add(open.tabId))
        } else {
          notGateable.add(key)
        }
      }
      answered(key)
    }

  /** Re-owns a restored file so the server's frames find the window's file, draft included, under their id. */
  const reown = (key: string, file: OpenFile, route: RuntimeWorkspaceFileRoute): void => {
    void migrateRestoredEditorFileOwner(file.id, route, options.environmentId)
      .then(
        (result) => result.ok,
        () => false
      )
      .then((ok) => {
        if (closed) {
          return
        }
        const stillRestored = restoredEditorReowns(
          options.getState(),
          key,
          options.environmentId
        ).some((left) => left.file.id === file.id)
        if (!ok && stillRestored) {
          // A gate now would draw the server's file over this one and drop its unsaved text.
          console.warn('[layout-owner] a restored editor could not move to the server')
          notGateable.add(key)
        }
        answered(key)
      })
  }

  const sendHandover = (key: string, open: DesktopTabHandover): void => {
    void slots.acquire(0, abort.signal).then(
      (release) => {
        if (closed) {
          release()
          return
        }
        const finish = answer(key, open)
        sendInOrder(options.environmentId, key, open.commands, (reply) => {
          release()
          finish(reply)
        })
      },
      () => {}
    )
  }

  return {
    admits: (key, scope = 'workspace') => {
      if (closed || notGateable.has(key) || waiting.has(key)) {
        return false
      }
      // Recomputed on each ask: a tab opened meanwhile goes too, and a tab closed meanwhile does not.
      const state = options.getState()
      const editorsOnly = scope === 'owned-editors'
      const layout = options.serverLayout(key)
      // Browser refusals hold this host's own layout, not another host waiting on its editors.
      // A partially accepted browser must not reappear after the desktop closes it.
      const refused = refusedBrowsers.get(key)
      if (!editorsOnly && refused) {
        if (
          state.unifiedTabsByWorktree[key]?.some((tab) => refused.has(tab.id)) ||
          layout?.tabs.some((tab) => refused.has(tab.id))
        ) {
          return false
        }
        refusedBrowsers.delete(key)
      }
      if (editorsOnly && !layout) {
        return false
      }
      const reowns = editorsOnly ? [] : restoredEditorReowns(state, key, options.environmentId)
      if (reowns.some(({ route }) => !route)) {
        awaitingRoute.add(key)
      } else if (!editorsOnly) {
        awaitingRoute.delete(key)
      }
      if (reowns.length > 0) {
        // Hand-overs wait: a re-owned file's tab is then named as the server names it. A file whose
        // route is not known yet holds the gate until a routing change asks again.
        const ready = reowns.flatMap(({ file, route }) => (route ? [{ file, route }] : []))
        if (ready.length > 0) {
          waiting.set(key, ready.length)
          for (const { file, route } of ready) {
            reown(key, file, route)
          }
        }
        return false
      }
      const tabs = handedOver.get(key)
      // Only the incoming server asks peers. They must not hand the request back to it.
      const otherHosts = editorsOnly ? null : new Set<string>()
      const handovers = desktopOnlyHandovers(
        state,
        key,
        layout,
        options.environmentId,
        options.pairedDeviceId?.() ?? null,
        otherHosts
      ).filter((open) => !tabs?.has(open.tabId))
      for (const host of otherHosts ?? []) {
        if (!options.keepEditors?.(host, key)) {
          awaitingRoute.add(key)
          return false
        }
      }
      const opens: DesktopTabHandover[] = []
      for (const open of handovers) {
        if (open.commands.length === 0) {
          const entry = handedOver.get(key) ?? new Map<string, HandedOver>()
          handedOver.set(key, entry.set(open.tabId, open))
        } else {
          opens.push(open)
        }
      }
      // Handed over, then closed here before the gate: the server's frames would draw it back.
      const closedSince = [...(handedOver.get(key)?.values() ?? [])].filter(
        (tab) => !showsDesktopTab(state, key, tab)
      )
      if (opens.length === 0 && closedSince.length === 0) {
        // After admission a different host's redraw is not a user closing these tabs.
        handedOver.delete(key)
        return true
      }
      waiting.set(key, opens.length + closedSince.length)
      for (const tab of closedSince) {
        handedOver.get(key)?.delete(tab.tabId)
        closeOnServer(key, tab)
      }
      for (const open of opens) {
        sendHandover(key, open)
      }
      return false
    },
    isWaiting: (key) => waiting.has(key),
    keepsOnMirror: (key) =>
      notGateable.has(key) || refusedBrowsers.has(key) || awaitingRoute.has(key),
    waitsOnFiles: () => awaitingRoute.size > 0,
    waitsOnBrowserTabs: () => refusedBrowsers.size > 0,
    hasPending: () =>
      waiting.size > 0 ||
      notGateable.size > 0 ||
      refusedBrowsers.size > 0 ||
      awaitingRoute.size > 0,
    close: () => {
      closed = true
      abort.abort()
    }
  }
}
