import type { AgentSessionExecutionLocation } from '#shared/agent-session/lifecycle/agent-session-record'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import { namesSameLocalWorktreePath } from '#shared/worktree/id'
import { savedSessionId } from '../../agent-session/lifecycle/saved-structured-agent-session-restoration'
import { isWorkspaceSelectorNotFound } from '../../workspaces/catalog/workspace-selector-candidates'
import type { WorkspaceLayouts } from '../../workspace-layout/workspace-layouts-contract'
import type { StructuredSessionLocations } from './structured-session-locations'
import type { WorkspaceChatRecords } from './workspace-chat-records'

export type InterruptedChatMovesHost = {
  readonly locations: Pick<StructuredSessionLocations, 'resolve'>
  readonly records: Pick<WorkspaceChatRecords, 'moveChat' | 'workspaceOf'>
  /** Whether a tab could be moved there: an archived workspace takes none. */
  takesTabs(workspaceId: string): boolean
  savedTabs(): Readonly<Record<string, readonly Tab[]>>
  applyLayoutCommand: WorkspaceLayouts['applyLayoutCommand']
}

type PlaceOf = (workspaceId: string) => Promise<AgentSessionExecutionLocation | null>

type SplitChat = { sessionId: string; tabId: string; tabIn: string }

function splitChats(
  savedTabs: Readonly<Record<string, readonly Tab[]>>,
  chats: readonly { sessionId: string; workspaceId: string }[]
): SplitChat[] {
  const recordIn = new Map(chats.map((chat) => [chat.sessionId, chat.workspaceId]))
  return Object.entries(savedTabs).flatMap(([tabIn, tabs]) =>
    tabs.flatMap((tab) => {
      const sessionId = savedSessionId(tab)
      const recorded = sessionId ? recordIn.get(sessionId) : undefined
      return sessionId && recorded && !namesSameLocalWorktreePath(recorded, tabIn, process.platform)
        ? [{ sessionId, tabId: tab.id, tabIn }]
        : []
    })
  )
}

/**
 * A move saves the chat's record, then its tab, in two databases, so a stop in between leaves them
 * in different workspaces. The record names where the chat was going: its tab follows it there.
 */
export async function finishInterruptedChatMoves(
  host: InterruptedChatMovesHost,
  chats: readonly { sessionId: string; workspaceId: string }[]
): Promise<void> {
  const split = splitChats(host.savedTabs(), chats)
  const places = new Map<string, ReturnType<PlaceOf>>()
  // Null only for a workspace that is gone; one that could not be read leaves its chat for the next start.
  const placeOf: PlaceOf = (workspaceId) => {
    const known =
      places.get(workspaceId) ??
      host.locations.resolve(`id:${workspaceId}`).catch((error: unknown) => {
        if (isWorkspaceSelectorNotFound(error)) {
          return null
        }
        throw error
      })
    places.set(workspaceId, known)
    return known
  }
  for (const chat of split) {
    try {
      await rejoin(host, chat, placeOf)
    } catch (error) {
      console.warn('[agent-session-tabs] finishing an interrupted chat move failed:', error)
    }
  }
}

async function rejoin(
  host: InterruptedChatMovesHost,
  chat: SplitChat,
  placeOf: PlaceOf
): Promise<void> {
  const { sessionId, tabId, tabIn } = chat
  // Read for each tab: the chat's previous one may have changed it.
  const recordIn = await host.records.workspaceOf(sessionId)
  if (!recordIn) {
    return
  }
  const tabPlace = await placeOf(tabIn)
  // A removed or replaced project's leftover layout is no move.
  if (!tabPlace) {
    return
  }
  const recordPlace = await placeOf(recordIn)
  if (!recordPlace) {
    // The workspace it was going to is gone, so the chat stays where its tab is.
    await host.records.moveChat(sessionId, recordIn, tabIn)
    return
  }
  if (
    recordPlace.workspaceId === tabPlace.workspaceId ||
    recordPlace.executionHostId !== tabPlace.executionHostId
  ) {
    return
  }
  // An older Orca opened a second tab in the new workspace instead of moving this one.
  const opened = host.savedTabs()[recordIn]?.some((tab) => savedSessionId(tab) === sessionId)
  // Closing here would leave the chat only where no tab can go.
  if (opened && !host.takesTabs(recordIn)) {
    return
  }
  const reply = await host.applyLayoutCommand(
    opened
      ? { type: 'closeTabs', workspace: tabIn, tabIds: [tabId], force: true }
      : {
          type: 'moveTabToWorkspace',
          workspace: tabIn,
          toWorkspace: recordIn,
          tabs: [{ tabId, newTabId: tabId, newEntityId: sessionId }]
        }
  )
  if (!reply.ok) {
    console.warn('[agent-session-tabs] an interrupted chat move stays unfinished:', reply.code)
  }
}
