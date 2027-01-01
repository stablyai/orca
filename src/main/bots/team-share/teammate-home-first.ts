// A teammate's own list in their agent's Home is never first read empty: before any of their calls
// reads or writes a tab list, their Home Chat is opened into it, selected, as `bots.chat.open` makes it.
import { botHome, botHomeOpenable, botHomeStartedAt } from '#shared/bots/chats/bot-home-of'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { tabListOfPty } from '../../runtime/session-tabs/person/person-workspace-target'
import { runtimeBotChats } from '../chats/bot-chat-session'
import { showBotSessionTab } from '../chats/bot-session-tab-show'
import { teammateTabListKey, type TabTeammate } from './teammate-rules'

// One in-flight open per list and share; dropped only once it settles, so retries join it instead of
// starting a second concurrent open.
const opening = new WeakMap<OrcaRuntimeService, Map<string, Promise<void>>>()
const inFlight = new Set<Promise<void>>()

/** How long a tab call waits for the open; past it the call answers unpublished while the open continues. */
export const TEAMMATE_HOME_FIRST_WAIT_MS = 3000

/** Resolves once every in-flight first-Home open (on `runtime`, or globally when omitted) has settled. */
export async function teammateHomeFirstSettled(runtime?: OrcaRuntimeService): Promise<void> {
  while (true) {
    const pending = runtime ? [...(opening.get(runtime)?.values() ?? [])] : [...inFlight]
    if (pending.length === 0) {
      return
    }
    await Promise.allSettled(pending)
  }
}

/** Resolves once the teammate's own list has held a tab, opening their Home into it if it never has,
 *  or if they never had a Home: then its tabs are what someone else opened while viewing it.
 *  Never rejects: a Home that fails or is slow to open leaves the list unpublished for this call. */
export function teammateHomeFirst(
  runtime: OrcaRuntimeService,
  teammate: TabTeammate
): Promise<void> {
  const agent = runtime.parts.bots.records.list().find((entry) => entry.id === teammate.botId)
  const of = { accountId: teammate.accountId }
  if (!agent || !botHomeOpenable(agent, of)) {
    return Promise.resolve()
  }
  const list = tabListOfPty({
    worktreeId: folderWorkspaceKey(agent.folderWorkspaceId),
    holder: teammateTabListKey(teammate)
  })
  const frames = runtime.parts.tabs.teammateWorkspaceFrames
  const neverHadHome = botHome(agent, of) === null && botHomeStartedAt(agent, of) === undefined
  if (frames.hasHeldTabs(list) && !neverHadHome) {
    return Promise.resolve()
  }
  const share = agent.shares?.find(
    (entry) => entry.kind === 'account' && entry.accountId === teammate.accountId
  )
  const key = `${list}\0${share?.shareId ?? ''}`
  const byList = opening.get(runtime) ?? new Map<string, Promise<void>>()
  opening.set(runtime, byList)
  let open = byList.get(key)
  if (!open) {
    const started: Promise<void> = Promise.resolve()
      .then(() => runtime.parts.bots.records.assertEnabled())
      .then(() =>
        runtimeBotChats(runtime).withChat(teammate.botId, of, async (sessionId) => {
          // A tab filed meanwhile stands, unless this is their first Home: a viewer may have filed it.
          if (neverHadHome || !frames.hasHeldTabs(list)) {
            await showBotSessionTab(runtime.parts.chats, agent, sessionId)
          }
        })
      )
      .catch((error: unknown) => {
        console.warn('[team-share] could not open a teammate’s Home first', error)
      })
      .finally(() => {
        inFlight.delete(started)
        if (byList.get(key) === started) {
          byList.delete(key)
        }
      })
    open = started
    inFlight.add(started)
    byList.set(key, open)
  }
  const pending = open
  let timer: ReturnType<typeof setTimeout> | undefined
  const gaveUp = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), TEAMMATE_HOME_FIRST_WAIT_MS)
  })
  return Promise.race([pending, gaveUp])
    .then((outcome) => {
      if (outcome === 'timeout') {
        console.warn('[team-share] a teammate’s Home is slow to open; their tab call goes on')
      }
    })
    .finally(() => clearTimeout(timer))
}
