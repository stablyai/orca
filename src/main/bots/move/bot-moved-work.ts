// A moving bot's automations with their runs, the outside conversations of its chats, and whom each chat
// acts for. All of it names chats, which have other ids on the new computer.
import { z } from 'zod'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import type { Automation } from '#shared/automations/automation-definition'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import type { Bot } from '#shared/bot-types'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { isRecord } from '#shared/validation/record'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { comesToNewOwner } from './bot-new-owner'
import {
  type StoredAutomationRun,
  withoutLocalBotId
} from '../../automations/run-history/automation-run-bot'
import { linksOf } from '../../external-conversations/external-conversation-link-parser'
import type { StorePartsPick } from '../../persistence/loading-store/store-parts'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type {
  BotConversationActsFor,
  BotConversationActsForStore
} from '../../runtime/orchestration/db/bot-requests/bot-conversation-acts-for-store'

// The profile reads its own without a schema, so this asks for what it can't do without.
const isAutomation = (value: unknown): boolean =>
  isRecord(value) &&
  [value.id, value.name, value.rrule].every((each) => typeof each === 'string') &&
  [value.dtstart, value.nextRunAt, value.createdAt].every((each) => typeof each === 'number')
const isRun = (value: unknown): boolean =>
  isRecord(value) &&
  !('botIdAtAdmission' in value) &&
  [value.id, value.automationId].every((each) => typeof each === 'string')

export const MovedWork = lazyZodSchema(() =>
  z.strictObject({
    /** The bot's home workspace on the old computer. */
    workspace: z.string(),
    automations: z.array(z.custom<Automation>(isAutomation)),
    runs: z.array(z.custom<AutomationRun>(isRun)),
    // On the strict envelope, so an older host can't pass an ownership flag on to another bot.
    admittedRunIds: z.array(z.string()).optional(),
    /** By automation, how far its next run's hour was from UTC on the clock the old computer read it on, in minutes. */
    clocks: z.record(z.string(), z.number()),
    links: z.unknown().transform(linksOf),
    /** By the chat's /clear root. */
    actsFor: z.record(
      z.string(),
      z.custom<BotConversationActsFor>((value) => isRecord(value) && Array.isArray(value.actsFor))
    )
  })
)
type MovedWork = z.infer<typeof MovedWork>

export type WorkStores = {
  store: Pick<
    RuntimeStore,
    | 'getFolderWorkspaces'
    | 'updateFolderWorkspace'
    | 'listAutomations'
    | 'deleteAutomation'
    | 'getAutomationRunsSnapshot'
  > &
    StorePartsPick<{ automations: 'putMovedAutomations' | 'automationClocks' }>
  actsFor: Pick<
    BotConversationActsForStore,
    'listBotConversationActsFor' | 'recordBotConversationActsFor'
  >
}

/** `chats`: the root of each chat that goes along. A conversation whose chat doesn't starts a new one. */
export function movingWork(
  { store, actsFor }: WorkStores,
  bot: Bot,
  chats: Readonly<Record<string, string>>,
  toNewOwner = false
): MovedWork {
  const home = store.getFolderWorkspaces().find(({ id }) => id === bot.folderWorkspaceId)
  const known = new Set(Object.entries(chats).flat())
  const automations = store.listAutomations().filter((each) => each.bot?.botId === bot.id)
  const ids = new Set(automations.map(({ id }) => id))
  const comes = (from: { source: string } | undefined) =>
    !toNewOwner || !from || comesToNewOwner(from)
  const runs: StoredAutomationRun[] = store
    .getAutomationRunsSnapshot()
    .filter((run) => ids.has(run.automationId) && comes(run.event))
  const admittedRunIds = runs.filter((run) => run.botIdAtAdmission === bot.id).map((run) => run.id)
  return {
    workspace: bot.folderWorkspaceId,
    automations,
    runs: runs.map(withoutLocalBotId),
    ...(admittedRunIds.length ? { admittedRunIds } : {}),
    clocks: store.parts.automations.automationClocks(automations),
    links: linksOf(home?.externalConversations).filter(
      (link) => known.has(link.sessionId) && comes(link)
    ),
    actsFor: Object.fromEntries(actsFor.listBotConversationActsFor(Object.values(chats)))
  }
}

/** False when something in it isn't this bot's, or has an id that is another's here, as in a copied profile. */
export function takesWork(
  { store }: WorkStores,
  botId: string,
  { automations, runs, admittedRunIds = [], links, actsFor }: MovedWork,
  chats: Readonly<Record<string, string>>
): boolean {
  const known = new Set(Object.entries(chats).flat())
  const ids = new Set(automations.map(({ id }) => id))
  const runIds = new Set(runs.map(({ id }) => id))
  const keyOf = (link: MovedWork['links'][number]) => JSON.stringify([link.source, link.externalId])
  const keys = new Set(links.map(keyOf))
  const others = store
    .getFolderWorkspaces()
    .flatMap(({ externalConversations }) => linksOf(externalConversations))
    .filter(({ bot }) => bot && bot.botId !== botId)
  return (
    automations.every(({ bot }) => bot?.botId === botId) &&
    runIds.size === runs.length &&
    runs.every(({ automationId }) => ids.has(automationId)) &&
    admittedRunIds.every((id) => runIds.has(id)) &&
    links.every(({ bot, sessionId }) => (bot?.botId ?? botId) === botId && known.has(sessionId)) &&
    !others.some((link) => keys.has(keyOf(link))) &&
    Object.keys(actsFor).every((root) => known.has(root)) &&
    !store.listAutomations().some(({ id, bot }) => ids.has(id) && bot?.botId !== botId) &&
    !store
      .getAutomationRunsSnapshot()
      .some(({ id, automationId }) => runIds.has(id) && !ids.has(automationId))
  )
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
 *  a due automation would be skipped, a message of a conversation refused. Both are safe to repeat. That
 *  returns how to take them out again when the bot could not be saved. */
export function workHere(
  { store, actsFor }: WorkStores,
  botId: string,
  work: MovedWork,
  workspace: string
): () => () => void {
  for (const [root, record] of Object.entries(work.actsFor)) {
    actsFor.recordBotConversationActsFor(root, record)
  }
  return () => {
    // What it left when it went away from here.
    const old = store.listAutomations().filter(({ bot }) => bot?.botId === botId)
    const oldRuns = store
      .getAutomationRunsSnapshot()
      .filter((run) => old.some(({ id }) => id === run.automationId))
    old.forEach(({ id }) => store.deleteAutomation(id))
    store.updateFolderWorkspace(workspace, { externalConversations: work.links })
    const admitted = new Set(work.admittedRunIds)
    const runs = work.runs.map((run) =>
      admitted.has(run.id) ? { ...run, botIdAtAdmission: botId } : run
    )
    store.parts.automations.putMovedAutomations(work.automations, runs, work.clocks)
    return () => {
      store.updateFolderWorkspace(workspace, { externalConversations: [] })
      work.automations.forEach(({ id }) => store.deleteAutomation(id))
      store.parts.automations.putMovedAutomations(
        old,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the store's own rows, put back
        oldRuns as AutomationRun[],
        store.parts.automations.automationClocks(old)
      )
    }
  }
}
