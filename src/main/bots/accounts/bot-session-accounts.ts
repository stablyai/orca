// The saved account a session must run on because a bot's owner chose it: the session's own bot, or
// the bot whose chat started it as a worker, however many workers up. Never the computer's selection.
import type { Bot } from '#shared/bot-types'
import { chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import { botAccountChoice, type BotAccounts } from '#shared/bots/settings/bot-accounts'
import { botOfHomeWorkspace } from '#shared/bots/workspaces/bot-homes'
import {
  SAVED_ACCOUNT_PROVIDERS,
  savedAccountProviderOfAgent,
  type SavedAccountHost,
  type SavedAccountProviders
} from '../../saved-accounts/saved-account-providers'
import type {
  ChosenAccountSession,
  ChosenSessionAccount,
  ChosenSessionAccounts
} from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-chosen-account'
import type { DispatchContextRow } from '../../runtime/orchestration/db/orchestration-records'
import { BotAccountError } from './bot-account-error'
import { hasOwnProvider, usableSavedAccount } from './bot-account-choices'

type BotOnAccounts = Pick<Bot, 'id' | 'name' | 'folderWorkspaceId' | 'accounts'>
type StarterRow = Pick<DispatchContextRow, 'id' | 'creator_pane_key' | 'creator_dispatch_id'> & {
  creator_orca_session_id: string | null
}

export type BotSessionStarter = { sessionId: string } | { dispatchId: string }

export type BotSessionAccountSources = {
  bots: () => readonly BotOnAccounts[]
  accounts: SavedAccountHost
  /** The bot a group chat seat belongs to. */
  groupSeatBotId: (sessionId: string) => string | undefined
  chatRoot: (sessionId: string) => string
  workspaceOfSession: (sessionId: string) => string | undefined
  /** The Dispatch that created this chat as a worker; none for a chat that was handed one later. */
  dispatchOfWorker: (root: string) => StarterRow | undefined
  dispatchById: (dispatchId: string) => StarterRow | undefined
  providers?: SavedAccountProviders
}

const UNKNOWN_STARTER =
  "Orca can't tell which bot started this chat, so it can't tell which account to use. Start the work again from the bot's chat."

const HOW_TO_FIX = 'Choose another account in the bot’s settings, or go back to the default.'

export class BotSessionAccounts implements ChosenSessionAccounts {
  constructor(private readonly sources: BotSessionAccountSources) {}

  private get providers(): SavedAccountProviders {
    return this.sources.providers ?? SAVED_ACCOUNT_PROVIDERS
  }

  pins(session: ChosenAccountSession): boolean {
    try {
      return this.pinOf(session) !== undefined
    } catch {
      return true
    }
  }

  hasAnyChoice({ sessionId, location }: ChosenAccountSession): boolean {
    try {
      return this.choosesAny(() => this.botOf({ sessionId }, location.workspaceId))
    } catch {
      return true
    }
  }

  async resolve(session: ChosenAccountSession): Promise<ChosenSessionAccount | null> {
    const pin = this.pinOf(session)
    if (pin === undefined) {
      return null
    }
    const { label, sessions, accountId } = this.usable(pin, session.provider)
    if (session.location.wslDistro !== null) {
      throw new BotAccountError(
        `This bot has its own ${label} account, which can't be used in a WSL workspace.`
      )
    }
    const { accounts } = this.sources
    try {
      const account = usableSavedAccount(label, sessions, accountId, accounts)
      const home = await sessions.home(account.id, accounts).catch(() => {
        throw new BotAccountError(
          `Orca can't confirm the sign-in of the ${label} account chosen for this bot, ${account.label}. Sign in to it again in Settings → Accounts.`
        )
      })
      return {
        accountId,
        moves: sessions.moves,
        home,
        current: () => {
          try {
            return this.pinOf(session) === accountId
          } catch {
            return false
          }
        }
      }
    } catch (error) {
      throw error instanceof BotAccountError
        ? new BotAccountError(`${error.message} ${HOW_TO_FIX}`)
        : error
    }
  }

  /** Refuses a worker that would run where a bot's own account can't follow it. `agent` is null
   *  when Orca can't tell which one it is, so any choice may be the one it would ignore. */
  assertStartable(
    agent: string | null,
    starter: BotSessionStarter,
    place: 'terminal' | 'server'
  ): void {
    const pinned =
      agent === null
        ? this.choosesAny(() => this.botOf(starter))
        : this.pinFor(agent, () => this.botOf(starter)) !== undefined
    if (!pinned) {
      return
    }
    const label =
      agent && (savedAccountProviderOfAgent(agent, this.providers)?.entry.label ?? agent)
    throw new BotAccountError(
      place === 'terminal'
        ? `This bot has its own ${label ? `${label} account` : 'accounts'}, which only chat workers can use, and this worker would run in a terminal.`
        : `This bot has its own ${label ? `${label} account` : 'accounts'} on this computer, which a worker on another computer can't use. Start it here, without --on.`
    )
  }

  /** Refuses handing work to an open chat that isn't held to the same account as its starter. */
  assertTakesWork(chat: ChosenAccountSession, starter: BotSessionStarter): void {
    const pin = this.pinFor(chat.provider, () => this.botOf(starter))
    if (pin === undefined || (pin !== null && this.pinOf(chat) === pin)) {
      return
    }
    const label =
      savedAccountProviderOfAgent(chat.provider, this.providers)?.entry.label ?? chat.provider
    throw new BotAccountError(
      `This bot has its own ${label} account, which that chat isn't set to use. Start a new worker for it, without --terminal.`
    )
  }

  private choosesAny(botOf: () => BotOnAccounts | null): boolean {
    return this.sources.bots().some(({ accounts }) => accounts) && botOf()?.accounts !== undefined
  }

  private pinOf(session: ChosenAccountSession): string | null | undefined {
    const { sessionId, provider, location } = session
    return this.pinFor(provider, () => this.botOf({ sessionId }, location.workspaceId))
  }

  /** The chosen id, null for a choice that can't be read or understood, undefined for no choice.
   *  Reads no history unless some bot has one that concerns this agent. */
  private pinFor(agent: string, botOf: () => BotOnAccounts | null): string | null | undefined {
    const provider = savedAccountProviderOfAgent(agent, this.providers)?.key ?? null
    const choice = (accounts: BotAccounts | undefined): string | null | undefined => {
      if (provider !== null) {
        return botAccountChoice(accounts, provider)
      }
      // An agent this version ties to no account may be the one a newer Orca saved a choice for.
      return Object.keys(accounts ?? {}).some((key) => !hasOwnProvider(this.providers, key))
        ? null
        : undefined
    }
    return this.sources.bots().some(({ accounts }) => choice(accounts) !== undefined)
      ? choice(botOf()?.accounts)
      : undefined
  }

  private usable(pin: string | null, agent: string) {
    const provider = savedAccountProviderOfAgent(agent, this.providers)
    if (!provider) {
      throw new BotAccountError(
        `This bot has an account choice that this Orca can't match to its agent. Update Orca on this computer, or clear the choice that orca bot list shows, with orca bot set --account <name>=default.`
      )
    }
    const { label, sessions } = provider.entry
    if (pin === null) {
      throw new BotAccountError(
        `Orca can't read which ${label} account this bot runs on. ${HOW_TO_FIX}`
      )
    }
    if (sessions === 'one-at-a-time') {
      throw new BotAccountError(
        `This Orca runs one ${label} account at a time, so the one chosen for this bot can't be used. Update Orca on this computer. ${HOW_TO_FIX}`
      )
    }
    return { label, sessions, accountId: pin }
  }

  /** A worker belongs to the bot whose chat started it, wherever it works; every other chat, and a
   *  worker a person started, to the bot whose home it is in. */
  private botOf(
    start: BotSessionStarter,
    workspaceId?: string,
    seen = new Set<string>()
  ): BotOnAccounts | null {
    if ('dispatchId' in start) {
      const row = this.sources.dispatchById(start.dispatchId)
      if (!row) {
        throw new BotAccountError(UNKNOWN_STARTER)
      }
      return this.starterBotOf(row, seen)
    }
    const { sessionId } = start
    const bots = this.sources.bots()
    const seat = this.sources.groupSeatBotId(sessionId)
    const seated = seat && bots.find(({ id }) => id === seat)
    if (seated) {
      return seated
    }
    const root = this.sources.chatRoot(sessionId)
    const workspace =
      workspaceId ??
      this.sources.workspaceOfSession(sessionId) ??
      this.sources.workspaceOfSession(root)
    const row = this.sources.dispatchOfWorker(root)
    // A chat that is gone can't show whether it was a bot's.
    if (!row && workspace === undefined) {
      throw new BotAccountError(UNKNOWN_STARTER)
    }
    return (row && this.starterBotOf(row, seen)) || botOfHomeWorkspace(bots, workspace) || null
  }

  private starterBotOf(row: StarterRow, seen: Set<string>): BotOnAccounts | null {
    if (seen.has(row.id)) {
      throw new BotAccountError(UNKNOWN_STARTER)
    }
    seen.add(row.id)
    const creator =
      row.creator_orca_session_id ??
      (row.creator_pane_key ? chatPaneKeySessionId(row.creator_pane_key) : null)
    if (creator) {
      return this.botOf({ sessionId: creator }, undefined, seen)
    }
    return row.creator_dispatch_id
      ? this.botOf({ dispatchId: row.creator_dispatch_id }, undefined, seen)
      : null
  }
}
