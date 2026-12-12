import { BotShareNameChanges } from './bot-share-name-changes'
import {
  type BotAllocationCheckpoint,
  type BotEdit,
  type BotReportsMoved,
  type BotStore,
  persistBotStore,
  requireBotStore,
  type BotHomeFollowChanges,
  type BotHomeSave,
  saveHomePermissionFollowed,
  requireStoredBot,
  saveBotHomeChange
} from './bot-controller-store'
// The bots on this computer, each homed in a folder workspace of the hidden Bots project group.
import { BOT_IMPORT_REPLY_FILE } from '../../shared/bots/bot-import'
import { join } from 'node:path'
import { BOT_AVATAR_FILE, type BotPictureRevision, isUploadAvatar } from '../../shared/bot-avatar'
import type { Bot, BotAgent } from '../../shared/bot-types'
import { botFolderName } from '../../shared/bots/bot-folder-name'
import { assertBotNameFree, freeBotName } from './bot-free-name'
import { areHostBotsEnabled, assertHostBotsEnabled } from './bot-team-policy'
import type { BotRosterEntry } from '../../shared/bot-roster'
import {
  applyBotUpdates,
  type BotCreateParams,
  type BotDeleteParams
} from '../../shared/rpc-contract/bots-params'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { botOfferCreation } from './bot-offer-creation'
import { assertBotOwnsHome, type BotHomeFilesystem, botHomeFolder, writeBotHome } from './bot-home'
import { type BotSlackIcons, botSlackIconsOf } from './bot-slack-icon-store'
import { type BotMemoryRecord, hostBotMemoryRecord } from './bot-memory-record'
import { stampBotLinkOwners } from '../../shared/bot-link-owners'
import {
  botForManualPicture,
  knownBotPicture,
  readBotHomePicture,
  writeBotAvatarImage
} from './bot-avatar-revision'
import { allocateBotHome, makeBotsHome, type BotsHomeCreateInput } from './bot-home-workspace'
import { withoutBotHandover } from './bot-side-chat-handover'
import { newBotRecord } from './bot-new-record'
import { readHostBotRoster } from './bot-host-roster'
import { moveBotReportsUp, resolveBotReportsTo, saveBotReportsTo } from './bot-reports-to-store'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'
import type { BotHomeOf } from '../../shared/bots/bot-home-of'

/** Where a new bot came from, kept on its record. */
export type BotOrigin = Partial<Pick<Bot, 'sharedFrom' | 'templateId'>>

export type BotControllerDependencies = {
  getStore: () => RuntimeStore | null
  /** A bot record was saved or removed; `catalogChanged` when its home workspace was added, renamed
   *  or removed with it, which the project catalog also announces. */
  notifyBotsWritten: (catalogChanged: boolean) => void
  /** The project-group controller's own create, so path checks match any folder workspace's. */
  createFolderWorkspace: (input: BotsHomeCreateInput) => Promise<FolderWorkspace>
  /** Ends the work held in the workspace (terminals, agent status) before it is forgotten. */
  deleteFolderWorkspace: (folderWorkspaceId: string) => Promise<unknown>
  /** Removes the automations that run as the bot, as their own delete does. */
  deleteBotAutomations: (botId: string) => Promise<void>
  /** Saved on another agent: its automations that follow it record that agent. */
  botAgentChanged?: (bot: Bot) => void
  /** Takes the bot out of every group room, as removing it from each would. */
  leaveBotGroups?: (botId: string) => Promise<void>
  botsRoot: () => string
  /** App-owned folder for the bots' drawn Slack icons, outside their homes. */
  slackIconsRoot: () => string
  filesystem: BotHomeFilesystem
  /** The Orca account signed in now, recorded on the links a bot gets. */
  accountUserId?: () => string | null
  /** Drops what this host keeps for a bot outside its record (its Look around), once it is deleted;
   *  the delete answers after it, so teammates' devices are ended by then. */
  forgetBot?: (botId: string) => Promise<void>
}

export class BotController {
  // One change at a time: two creates must never write the same home folder.
  private tail: Promise<unknown> = Promise.resolve()

  /** Each bot's MEMORY.md as Orca last recorded it: turn ends restore against it, Forget edits it. */
  readonly memory: BotMemoryRecord
  /** The drawn Slack icons of colored or dressed mascots, kept in Orca's app data. */
  readonly slackIcons: BotSlackIcons

  /** Fires when a teammate Home's title changes (bot-share-name-changes.ts). */
  readonly shareNames = new BotShareNameChanges()

  constructor(private readonly deps: BotControllerDependencies) {
    this.memory = hostBotMemoryRecord(deps.filesystem)
    this.slackIcons = botSlackIconsOf(this, deps, (work) => this.serialize(work))
  }

  /** Off, bots take no conversations or runs, and nothing creates or opens one; their homes stay. */
  enabled(): boolean {
    return areHostBotsEnabled(this.deps.getStore()?.getSettings())
  }

  assertEnabled(): void {
    assertHostBotsEnabled(this.deps.getStore()?.getSettings())
  }

  list(): Bot[] {
    return this.deps.getStore()?.getBots?.() ?? []
  }

  /** A fresh Generate can recover a lost profile save. A concurrent catalog change keeps its original guard. */
  async generationRevision(
    botId: string,
    seen: number,
    epoch?: string
  ): Promise<BotPictureRevision> {
    const store = requireBotStore(this.deps.getStore())
    const listed = requireStoredBot(store, botId)
    const home = await readBotHomePicture(this.deps, listed)
    return this.serialize(async () => {
      const currentStore = requireBotStore(this.deps.getStore())
      const current = requireStoredBot(currentStore, botId)
      if (
        current !== listed ||
        (listed.avatarRevision ?? 0) !== seen ||
        listed.avatarRevisionEpoch !== epoch
      ) {
        return { revision: seen, epoch }
      }
      const bot = knownBotPicture(home)
      if (listed !== bot) {
        currentStore.saveBot(bot)
        this.deps.notifyBotsWritten(false)
      }
      return { revision: bot.avatarRevision ?? 0, epoch: bot.avatarRevisionEpoch }
    })
  }

  /** The list with what a client needs to draw it as this host's own sidebar does. */
  listing(): { bots: Bot[]; botsEnabled: boolean; hideBotCreatedWorkspaces: boolean } {
    return {
      bots: this.list(),
      botsEnabled: this.enabled(),
      hideBotCreatedWorkspaces: this.deps.getStore()?.getUI?.().hideBotCreatedWorkspaces !== false
    }
  }

  /** Each bot with what it is for and who it reports to (bot-host-roster.ts). */
  roster(): Promise<BotRosterEntry[]> {
    return readHostBotRoster(this.list(), this.deps.botsRoot(), this.deps.filesystem)
  }

  /** `origin`: made from a link (with its sharer's SOUL.md) or a built-in template; its first turn runs
   *  first-run rules like any new bot's. */
  create(input: BotCreateParams, origin?: BotOrigin): Promise<Bot> {
    return this.serialize(async () => {
      const store = requireBotStore(this.deps.getStore())
      const bot = await this.makeBot(store, input, origin)
      store.saveBot(bot)
      await persistBotStore(store)
      this.deps.notifyBotsWritten(true)
      return bot
    })
  }

  readonly offers = botOfferCreation({
    queue: (work) => this.serialize(() => work(requireBotStore(this.deps.getStore()))),
    makeBot: (store, input, origin, checkpoint) => this.makeBot(store, input, origin, checkpoint),
    deleteBot: (botId) => this.delete({ botId, deleteFolder: true }, true),
    notify: () => this.deps.notifyBotsWritten(true)
  })
  readonly createFromOffer = this.offers.local

  /** The new bot with its home written, not yet saved; run inside the queue. */
  private async makeBot(
    store: BotStore,
    input: BotCreateParams,
    origin: BotOrigin = {},
    checkpoint?: BotAllocationCheckpoint
  ): Promise<Bot> {
    const name = freeBotName(store.getBotsIncludingPending?.() ?? store.getBots(), input.name)
    const draft = { ...newBotRecord({ ...input, name }, Date.now()), ...origin }
    const bot = { ...draft, ...(await allocateBotHome(this.deps, store, draft, input, checkpoint)) }
    const reply = input.importFrom?.reply?.trim()
    if (reply) {
      // The old bot's own words: read as data by the import, never sent as a turn.
      const home = botHomeFolder(bot, this.deps.botsRoot())
      await this.deps.filesystem.makeDirectory(join(home, 'import'))
      await this.deps.filesystem.writeText(join(home, BOT_IMPORT_REPLY_FILE), `${reply}\n`)
    }
    return bot
  }

  /** A hidden home for a bot group, made as a bot's is: `<bots root>/group-<slug>` in Bots. */
  createGroupHome(name: string, agent: Bot['agent']) {
    return this.serialize(() =>
      makeBotsHome(
        this.deps,
        requireBotStore(this.deps.getStore()),
        `group-${botFolderName(name)}`,
        name,
        agent
      )
    )
  }

  /** A function reads the bot as saved, inside the queue, so a concurrent edit is not lost.
   *  `reportsMoved` hears the reports this update filed under the bot's new manager. */
  update(botId: string, edit: BotEdit, reportsMoved?: BotReportsMoved): Promise<Bot> {
    return this.serialize(async () => {
      const store = requireBotStore(this.deps.getStore())
      const home = await readBotHomePicture(this.deps, requireStoredBot(store, botId))
      const asked = typeof edit === 'function' ? edit(home.bot) : edit
      // Checked here, inside the queue, so no two writes can close a cycle between them.
      const plan = asked ? resolveBotReportsTo(store, botId, asked) : null
      const updates = plan?.updates
      if (!plan || !updates) {
        // Only its line was asked for, so only pointers are saved: its own when the line changes,
        // and those of reports that move. Its home, picture and link owners are left as stored, and
        // the answer is the stored record, saved again or not: never a picture only the home holds.
        const own = plan?.own ? saveBotReportsTo(store, [plan.own]) : false
        if ((plan && saveBotReportsTo(store, plan.moved, reportsMoved)) || own) {
          this.deps.notifyBotsWritten(false)
        }
        return plan ? requireStoredBot(store, botId) : home.bot
      }
      const { moved } = plan
      const pictureChoice = [updates.avatar, updates.avatarColor, updates.avatarOutfit].some(
        (value) => value !== undefined
      )
      const bot =
        updates.avatar !== undefined
          ? botForManualPicture(this.deps, home, () => store.getFolderWorkspaces())
          : pictureChoice
            ? knownBotPicture(home)
            : home.bot
      if (updates.name !== undefined) {
        assertBotNameFree(store.getBotsIncludingPending?.() ?? store.getBots(), updates.name, botId)
      }
      const updated: Bot = { ...applyBotUpdates(bot, updates), updatedAt: Date.now() }
      // Any picture, color or outfit choice counts, even one that sets the same value again. Every other edit
      // keeps the highest revision seen, so rewriting bot.json from a record that lost it can't lower it.
      if (pictureChoice) {
        delete updated.generatedOverMascot
        updated.avatarRevision = (bot.avatarRevision ?? 0) + 1
      }
      const next = stampBotLinkOwners(bot, updated, () => this.deps.accountUserId?.() ?? null)
      if (home.known || pictureChoice) {
        await writeBotHome(this.deps.filesystem, botHomeFolder(next, this.deps.botsRoot()), next)
      }
      if (next.name !== bot.name) {
        store.updateFolderWorkspace(bot.folderWorkspaceId, { name: next.name })
      }
      store.saveBot(next)
      saveBotReportsTo(store, moved, reportsMoved)
      this.shareNames.saved(bot, next)
      this.deps.notifyBotsWritten(next.name !== bot.name)
      if (next.agent !== bot.agent) {
        this.deps.botAgentChanged?.(next)
      }
      return next
    })
  }

  /** A square PNG of at least Slack's 512 px becomes the bot's picture, kept in its home. With
   *  `expectedAvatarRevision`, refused (bot_avatar_changed, nothing written) once any other picture,
   *  color or outfit write has landed since that revision. */
  setAvatarImage(
    botId: string,
    png: Uint8Array,
    expectedAvatarRevision?: number,
    expectedAvatarEpoch?: string
  ): Promise<Bot> {
    return this.serialize(async () => {
      const store = requireBotStore(this.deps.getStore())
      const bot = requireStoredBot(store, botId)
      const next = await writeBotAvatarImage(
        this.deps,
        bot,
        png,
        () => store.getFolderWorkspaces(),
        expectedAvatarRevision,
        expectedAvatarEpoch
      )
      store.saveBot(next)
      this.deps.notifyBotsWritten(false)
      return next
    })
  }

  /** The uploaded picture's PNG; null when the bot shows a mascot, an emoji or its initial. */
  async readAvatarImage(botId: string): Promise<Buffer | null> {
    const bot = requireStoredBot(requireBotStore(this.deps.getStore()), botId)
    if (!isUploadAvatar(bot.avatar)) {
      return null
    }
    return this.deps.filesystem.readBytes(
      join(botHomeFolder(bot, this.deps.botsRoot()), BOT_AVATAR_FILE)
    )
  }

  /** Not a user edit: the Chat module names that person's Home Chat and its agent. Throws
   *  bot_not_shared, writing nothing, once a teammate's share is gone. */
  setHome(botId: string, of: BotHomeOf, home: BotHomeSave, agent?: BotAgent): Promise<Bot> {
    return this.serialize(async () => {
      const store = requireBotStore(this.deps.getStore())
      const { previous, next } = await saveBotHomeChange(this.deps, store, botId, of, home, agent)
      this.shareNames.saved(previous, next)
      this.deps.notifyBotsWritten(false)
      if (next.agent !== previous.agent) {
        this.deps.botAgentChanged?.(next)
      }
      return next
    })
  }

  /** Not a user edit: the mode each of a Default bot's Home chats now follows. */
  setHomePermissionFollowed(botId: string, changes: BotHomeFollowChanges): Promise<void> {
    return this.serialize(async () => saveHomePermissionFollowed(this.deps, botId, changes))
  }

  /** Its owner's first turn in its Chat is handled, so first-run rules end; a no-op for a bot not in them. */
  endFirstRun(botId: string): Promise<void> {
    return this.serialize(async () => {
      const store = requireBotStore(this.deps.getStore())
      const bot = store.getBots().find((entry) => entry.id === botId)
      if (bot?.firstRun) {
        const { firstRun: _done, remoteOfferKickoff: _remoteOfferKickoff, ...rest } = bot
        store.saveBot({ ...rest, updatedAt: Date.now() })
        this.deps.notifyBotsWritten(false)
      }
    })
  }

  delete(params: BotDeleteParams, includePending = false): Promise<{ deleted: boolean }> {
    const { botId, deleteFolder } = params
    return this.serialize(async () => {
      const store = requireBotStore(this.deps.getStore())
      const bot = requireStoredBot(store, botId, includePending)
      const folderPath = botHomeFolder(bot, this.deps.botsRoot())
      if (deleteFolder) {
        await assertBotOwnsHome(this.deps.filesystem, folderPath, botId)
      }
      // First, so none starts a run in a workspace being torn down; a failure leaves the bot to retry.
      await this.deps.deleteBotAutomations(botId)
      // Before its workspace goes, so its group turns freeze and a room it anchored moves.
      await this.deps.leaveBotGroups?.(botId)
      // Missing after a by-hand removal or an earlier failed delete; either way, go on.
      const workspaces = store.getFolderWorkspaces()
      const workspace =
        workspaces.find((entry) => entry.id === bot.folderWorkspaceId) ??
        (includePending && bot.folderWorkspaceId === bot.id
          ? workspaces.find((entry) => !entry.connectionId && entry.folderPath === folderPath)
          : undefined)
      if (workspace) {
        // Stops the workspace's processes, which could otherwise hold the folder open.
        await this.deps.deleteFolderWorkspace(workspace.id)
      }
      if (deleteFolder) {
        // Before the record goes, so a failed removal can be retried.
        await this.deps.filesystem.removeTree(folderPath)
      }
      // With the record, so a delete that failed above leaves its reports where they were.
      moveBotReportsUp(store, bot.id)
      store.removeBot(bot)
      await persistBotStore(store)
      await this.deps.forgetBot?.(bot.id)
      this.deps.notifyBotsWritten(true)
      return { deleted: true }
    }, botId)
  }

  private serialize<T>(work: () => Promise<T>, suppressBotId?: string): Promise<T> {
    const step = suppressBotId ? () => withoutBotHandover(suppressBotId, work) : work
    const run = this.tail.then(step, step)
    this.tail = run.catch(() => undefined)
    return run
  }
}
