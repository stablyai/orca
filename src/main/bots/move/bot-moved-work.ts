// A moving bot's automations with their runs, the outside conversations of its chats, and whom each chat
// acts for. All of it names chats, which have other ids on the new computer.
import { z } from 'zod'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import type { Automation } from '#shared/automations/automation-definition'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import type { Bot } from '#shared/bot-types'
import type { ExternalConversationLink } from '#shared/connectors/external-conversation-link'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { isRecord } from '#shared/validation/record'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { linksOf } from '../../external-conversations/external-conversation-link-parser'
import type { StorePartsPick } from '../../persistence/loading-store/store-parts'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type {
  BotConversationActsFor,
  BotConversationActsForStore
} from '../../runtime/orchestration/db/bot-requests/bot-conversation-acts-for-store'

export const MovedWork = lazyZodSchema(() =>
  z.strictObject({
    /** The bot's home workspace on the old computer. */
    workspace: z.string(),
    automations: z.array(z.custom<Automation>(isRecord)),
    runs: z.array(z.custom<AutomationRun>(isRecord)),
    links: z.array(z.custom<ExternalConversationLink>(isRecord)),
    /** By the chat's /clear root. */
    actsFor: z.record(z.string(), z.custom<BotConversationActsFor>(isRecord))
  })
)
type MovedWork = z.infer<typeof MovedWork>

export type WorkStores = {
  store: Pick<
    RuntimeStore,
    | 'getFolderWorkspaces'
    | 'updateFolderWorkspace'
    | 'listAutomations'
    | 'getAutomationRunsSnapshot'
  > &
    StorePartsPick<{ automations: 'putMovedAutomations' }>
  actsFor: Pick<
    BotConversationActsForStore,
    'listBotConversationActsFor' | 'recordBotConversationActsFor'
  >
}

/** `chats`: the root of each chat that goes along. A conversation whose chat doesn't starts a new one. */
export function movingWork(
  { store, actsFor }: WorkStores,
  bot: Bot,
  chats: Readonly<Record<string, string>>
): MovedWork {
  const home = store.getFolderWorkspaces().find(({ id }) => id === bot.folderWorkspaceId)
  const known = new Set(Object.entries(chats).flat())
  const automations = store.listAutomations().filter((each) => each.bot?.botId === bot.id)
  const ids = new Set(automations.map(({ id }) => id))
  return {
    workspace: bot.folderWorkspaceId,
    automations,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only read, to be written to a file
    runs: store
      .getAutomationRunsSnapshot()
      .filter((run) => ids.has(run.automationId)) as AutomationRun[],
    links: linksOf(home?.externalConversations).filter(({ sessionId }) => known.has(sessionId)),
    actsFor: Object.fromEntries(actsFor.listBotConversationActsFor(Object.values(chats)))
  }
}

/** False when one of its automations is another bot's here, as in a copied profile. */
export const takesWork = ({ store }: WorkStores, botId: string, sent: MovedWork): boolean => {
  const ids = new Set(sent.automations.map(({ id }) => id))
  return !store.listAutomations().some(({ id, bot }) => ids.has(id) && bot?.botId !== botId)
}

/** Every text that is one of `ids`, wherever it stands, so also in a field that is added later. */
export function renamed<T>(value: T, ids: ReadonlyMap<string, string>): T {
  const walk = (each: unknown): unknown => {
    if (typeof each === 'string') {
      return ids.get(each) ?? each
    }
    if (Array.isArray(each)) {
      return each.map(walk)
    }
    return isRecord(each)
      ? Object.fromEntries(
          Object.entries(each).map(([key, inner]) => [ids.get(key) ?? key, walk(inner)])
        )
      : each
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only texts change
  return walk(value) as T
}

/** What is called otherwise here. `chats`: each chat's id here by its old one, and by its root there. */
export const idsHere = (
  chats: readonly (readonly [string, string])[],
  workspaces: { old: string; here: string }
): ReadonlyMap<string, string> =>
  new Map([
    ...chats,
    ...chats.map(([old, here]) => [chatPaneKey(old), chatPaneKey(here)] as const),
    [folderWorkspaceKey(workspaces.old), folderWorkspaceKey(workspaces.here)] as const
  ])

/** `work` with the ids of here. Notes whom the chats act for. What it returns writes the rest, which must not be here without the bot:
 *  a due automation would be skipped, a message of a conversation refused. Both are safe to repeat. */
export function workHere(
  { store, actsFor }: WorkStores,
  work: MovedWork,
  workspace: string
): () => void {
  for (const [root, record] of Object.entries(work.actsFor)) {
    actsFor.recordBotConversationActsFor(root, record)
  }
  return () => {
    store.updateFolderWorkspace(workspace, { externalConversations: work.links })
    store.parts.automations.putMovedAutomations(work.automations, work.runs)
  }
}
