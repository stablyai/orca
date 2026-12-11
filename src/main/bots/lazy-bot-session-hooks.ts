import { isBotGroupMemberSession } from '../../shared/bots/bot-group'
import type { BotChatLookup } from '../runtime/integrations/automations/runtime-automation-target'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { StructuredMailOwner } from '../runtime/orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host-contract'
import { getOrCreateLoadedBotGroupRuntime } from './bot-group-runtime-slot'
import { pausedBotChatHoldsMail } from './bot-paused-mail'
import type { BotSessionHooks } from './bot-turn-ended'

/** Lazily loads `botSessionHooks` on first bot-session call while keeping `groupRoomOf` synchronous. */
export function createLazyBotSessionHooks(runtime: OrcaRuntimeService): BotSessionHooks {
  let loaded: BotSessionHooks | null = null
  let pending: Promise<BotSessionHooks> | null = null
  const load = (): Promise<BotSessionHooks> => {
    if (loaded) {
      return Promise.resolve(loaded)
    }
    pending ??= import('./bot-turn-ended').then(({ botSessionHooks }) => {
      loaded = botSessionHooks(runtime)
      return loaded
    })
    return pending
  }

  return {
    turnEnded: (sessionId, turnId, ended) => {
      void load()
        .then((hooks) => hooks.turnEnded(sessionId, turnId, ended))
        .catch((error: unknown) => console.warn('[bots] failed to load turnEnded hook', error))
    },
    turnReplied: (sessionId, turnId) => {
      void load()
        .then((hooks) => hooks.turnReplied(sessionId, turnId))
        .catch((error: unknown) => console.warn('[bots] failed to load turnReplied hook', error))
    },
    requestFailed: (failure) => {
      void load()
        .then((hooks) => hooks.requestFailed(failure))
        .catch((error: unknown) => console.warn('[bots] failed to load requestFailed hook', error))
    },
    groupRoomOf: (sessionId) =>
      isBotGroupMemberSession(sessionId)
        ? (getOrCreateLoadedBotGroupRuntime(runtime)?.store.memberOf(sessionId) ?? null)
        : null,
    recentChats: async (botId, sessionId) => (await load()).recentChats(botId, sessionId),
    unansweredQuestionNote: async (...args) => (await load()).unansweredQuestionNote(...args),
    chatsOf: async (bot, sessionId) => (await load()).chatsOf(bot, sessionId),
    sendItemMail: async (mail) => (await load()).sendItemMail(mail)
  }
}

/** Lazy mail owner using the loaded bot-group runtime slot without importing bot-group-runtime at boot. */
export function createLazyBotMailOwner(runtime: OrcaRuntimeService): StructuredMailOwner {
  return {
    mailHeld: (sessionId) => pausedBotChatHoldsMail(runtime, sessionId),
    beforeSend: (input) => {
      if (isBotGroupMemberSession(input.sessionId)) {
        getOrCreateLoadedBotGroupRuntime(runtime)?.reserveMailTurn(input)
      }
    },
    narrowBatch: (sessionId, messages) =>
      isBotGroupMemberSession(sessionId)
        ? (getOrCreateLoadedBotGroupRuntime(runtime)?.narrowMailBatch(sessionId, messages) ?? {
            messages,
            ended: []
          })
        : { messages, ended: [] }
  }
}

export function installLazyBotChatTreeIndex(runtime: OrcaRuntimeService): void {
  let loading = false
  const ensure = (): void => {
    if (runtime.botChatTreeIndex || loading || runtime.bots.list().length === 0) {
      return
    }
    loading = true
    void import('./bot-chat-tree-host')
      .then(({ runtimeBotChatTreeIndex }) => {
        runtime.botChatTreeIndex ??= runtimeBotChatTreeIndex(runtime)
      })
      .catch((error: unknown) => {
        loading = false
        console.warn('[bots] failed to load bot chat tree index', error)
      })
  }
  ensure()
  runtime.onBotsWritten(ensure)
}

export function wrapLazyGroupRoomChats(
  runtime: OrcaRuntimeService,
  homeBotChat: BotChatLookup
): BotChatLookup {
  return async (bot, id) => {
    const { withGroupRoomChats } = await import('./bot-group-runtime')
    return withGroupRoomChats(runtime, homeBotChat)(bot, id)
  }
}

export function notifyRemoteBotGroupMailArrivedLazy(
  runtime: OrcaRuntimeService,
  groupId: string
): void {
  void Promise.all([import('./bot-group-runtime'), import('./bot-group-remote-answers')])
    .then(([groups, remote]) =>
      remote.remoteRoomMailArrived(groups.runtimeBotGroups(runtime), groupId)
    )
    .catch((error: unknown) =>
      console.warn('[bot-groups] failed to handle remote room mail', error)
    )
}

export async function leaveBotGroupsLazy(
  runtime: OrcaRuntimeService,
  botId: string
): Promise<void> {
  const [{ forgetPairedServerAsksOf }, { runtimeBotGroups }] = await Promise.all([
    import('../runtime/orchestration/federation/paired-server-asks/paired-server-ask-removal'),
    import('./bot-group-runtime')
  ])
  forgetPairedServerAsksOf(runtime, botId)
  return runtimeBotGroups(runtime).removeBot(botId)
}

export function startBotGroupsSoonLazy(
  runtime: OrcaRuntimeService,
  isCurrent: () => boolean
): void {
  void import('./bot-group-runtime')
    .then(({ startBotGroupsSoon }) => {
      if (isCurrent()) {
        startBotGroupsSoon(runtime, isCurrent)
      }
    })
    .catch((error: unknown) => console.warn('[bot-groups] failed to load startup', error))
}
