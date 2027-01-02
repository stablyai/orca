import { recordSeatEdits } from '../chats/bot-seat-edits'
import { saveSharedPrimary } from './shared-primary-write'
import type { SharedPrimaryEdit } from '#shared/bots/settings/bot-shared-primary'
import { sameBotAgentSetup } from '#shared/bots/settings/bot-agent-setup'
import { releaseFallbackHoldsOnAgentChange } from '#shared/bots/fallback/bot-fallback-holds'
import { withBotSharesEmailed, withShareLevelsOf } from '#shared/bots/sharing/bot-team-shares'
import { botWorkChoices, type BotWorkChoices } from '#shared/bots/settings/bot-work-choices'
import { notifyLocalBotOwnershipGone } from '../../persistence/window-ownership-item-gone'
import { BotShareNameChanges } from '../sharing/bot-share-name-changes'
import { BotShareRoles } from '../team-share/bot-share-roles'
import type { TeamBotReports } from '../team-audit/team-bot-reports'
import {
  type BotAllocationCheckpoint,
  type BotEdit,
  type BotHomeAgentUpdate,
  type BotStore,
  findBotDeleteWorkspace,
  persistBotStore,
  requireBotStore,
  type BotHomeFollowChanges,
  type BotHomeSave,
  saveHomePermissionFollowed,
  requireStoredBot,
  saveBotHomeChange
} from './bot-controller-store'
import { saveClearedHome, type ClearedBotChat } from '../workspaces/bot-home-clear'
// The bots on this computer, each homed in a folder workspace of the hidden Bots project group.
import { BOT_IMPORT_REPLY_FILE } from '../../../shared/bots/create/bot-import'
import { join } from 'node:path'
import type { BotPictureRevision } from '../../../shared/bot-avatar'
import type { Bot } from '../../../shared/bot-types'
import { botFolderName } from '../../../shared/bots/folders/bot-folder-name'
import { assertBotNameFree, freeBotName } from '../create/bot-free-name'
import { areHostBotsEnabled, assertHostBotsEnabled } from '../access/bot-team-policy'
import {
  applyBotUpdates,
  type BotCreateParams,
  type BotDeleteParams
} from '../../../shared/rpc-contract/bots-params'
import type { ChatMoveCreateParams } from '#shared/rpc-contract/chat-move/chat-move-params'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { botOfferCreation } from '../requests/bot-offer-creation'
import { botArrivals } from '../move/bot-arrival'
import { botMovedWith } from '../move/bot-moved-with'
import { botDepartures } from '../move/bot-departure'
import { botOwnerOffers } from '../move/bot-owner-offers'
import { botOldOwners, type TakeOverCloud } from '../move/bot-old-owner'
import {
  assertBotOwnsHome,
  type BotHomeFilesystem,
  type BotSpecialty,
  botHomeFolder,
  readBotRoster,
  writeBotHome
} from '../workspaces/bot-home'
import { type BotSlackIcons, botSlackIconsOf } from '../connectors/bot-slack-icon-store'
import { type BotMemoryRecord, hostBotMemoryRecord } from '../soul-memory/bot-memory-record'
import { BotSoulRecord } from '../soul-memory/bot-soul-record'
import { stampBotLinkOwners } from '../../../shared/bot-link-owners'
import {
  BotAvatarUploadGate,
  botForManualPicture,
  knownBotPicture,
  readBotHomePicture
} from '../avatars/bot-avatar-revision'
import { allocateBotHome, makeBotsHome, type BotsHomeCreateInput } from './bot-home-allocation'
import { withoutBotHandover } from '../runs/bot-side-chat-handover'
import { suspendBotOwnSkillsSync } from '../skills/bot-own-skills-suspend'
import { newBotRecord } from '../create/bot-new-record'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import type {
  BotHandOver,
  BotMoveIdentity,
  BotMoveLeft,
  BotOldOwner
} from '#shared/bots/move/bot-move'
import type { BotHomeOf } from '../../../shared/bots/chats/bot-home-of'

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
  /** Writes down that its chat app logins go; while the bot is being deleted, no new one is let in. */
  forgetLogins?: (botId: string) => Promise<void>
  /** Writes what a bot that moves here has in Orca's own files, and returns its settings as they are here.
   *  Safe to repeat. `keep` writes what goes live in one save with its record, and returns how to take that
   *  back; `live` starts it once it is saved. */
  writeMovedRecords?: (
    move: BotMoveIdentity,
    path: string,
    moved: Readonly<Record<string, string>>,
    folderWorkspaceId: string
  ) => Promise<{ settings: Partial<Bot>; keep: () => () => void; live: () => void }>
  /** Opens a moved bot's question cards here, once it is saved. Safe to repeat. */
  openMovedCards?: (botId: string) => Promise<void>
  connectorCloud?: () => TakeOverCloud | null
  /** Closes what Orca holds for the old owner of a bot that got a new one. Safe to repeat. */
  closeOldOwner?: (botId: string, old: BotOldOwner) => Promise<void>
  /** Has this computer act for the team, if it acts for another one. */
  selectTeam?: (orgId: string) => Promise<void>
  /** Whether bots are shared with teams at all now; absent is no. */
  sharingOn?: () => boolean
  /** A bot came whose old owner was somebody else: what is missing until it goes to work is done. */
  newOwnerCame?: () => void
  /** Ends the locks of a bot's chats as its move ended. Safe to repeat. */
  endDepartedChats?: (move: BotMoveIdentity) => Promise<void>
  /** What changed in it since the copy the other computer has; null where that isn't known any more. */
  changedInDepartingBot?: (move: BotMoveIdentity) => Promise<BotMoveLeft | null>
  /** The bot stays: its chats can be used here again. */
  unlockDepartedChats?: (move: BotMoveIdentity) => Promise<void>
  /** The bot stays after all: its chats take what they held. */
  releaseHeldMail?: (botId: string) => void
  /** Installs a chat of a bot that moved here from its kept file. */
  installArrivedChat?: (chat: ChatMoveCreateParams, file: string, worktree: string) => Promise<void>
  /** Takes the bot out of every group room, as removing it from each would. */
  leaveBotGroups?: (botId: string) => Promise<void>
  botsRoot: () => string
  /** App-owned folder for the bots' drawn Slack icons, outside their homes. */
  slackIconsRoot: () => string
  /** Where shares come from and their roles (bot-share-roles.ts). */
  shareRolesFile: () => string
  /** Tells a team's audit log who has its bots. */
  teamBotReports?: Pick<TeamBotReports, 'isOn' | 'add' | 'addOnce'> | undefined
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
  private sharesWrite: Promise<void> | null = null
  /** The bot whose share list `sharesWrite` saves, as it was before. */
  private beforeSharesWrite: Bot | null = null
  private readonly avatarUploads: BotAvatarUploadGate<BotStore>

  /** Each bot's MEMORY.md as Orca last recorded it: turn ends restore against it, Forget edits it. */
  readonly memory: BotMemoryRecord
  /** Each team bot's SOUL.md as its team's audit log last knew it. */
  readonly soul: BotSoulRecord
  /** The drawn Slack icons of colored or dressed mascots, kept in Orca's app data. */
  readonly slackIcons: BotSlackIcons

  /** Fires when a teammate Home's title changes (bot-share-name-changes.ts). */
  readonly shareNames = new BotShareNameChanges()
  /** What each person a bot is shared with may do with it. */
  readonly shareRoles: BotShareRoles

  constructor(private readonly deps: BotControllerDependencies) {
    this.memory = hostBotMemoryRecord(deps.filesystem)
    this.shareRoles = new BotShareRoles({
      file: deps.shareRolesFile,
      bots: () => this.listAsSaved(),
      changed: () => deps.notifyBotsWritten(false),
      ...(deps.accountUserId ? { account: deps.accountUserId } : {}),
      ...(deps.teamBotReports ? { reports: deps.teamBotReports } : {})
    })
    this.soul = new BotSoulRecord(deps.filesystem, (...call) => this.shareRoles.auditOf(...call))
    this.slackIcons = botSlackIconsOf(this, deps, (work) => this.serialize(work))
    this.avatarUploads = new BotAvatarUploadGate(
      {
        filesystem: deps.filesystem,
        botsRoot: deps.botsRoot,
        notifyBotsWritten: deps.notifyBotsWritten,
        requireStore: () => requireBotStore(deps.getStore()),
        requireBot: requireStoredBot
      },
      (work) => this.serialize(work)
    )
  }

  /** Off, bots take no conversations or runs, and nothing creates or opens one; their homes stay. */
  enabled(): boolean {
    return areHostBotsEnabled(this.deps.getStore()?.getSettings())
  }

  assertEnabled(): void {
    assertHostBotsEnabled(this.deps.getStore()?.getSettings())
  }

  /** How `bot` works now, the host's default included; without one, the default alone. */
  workChoices(bot: Pick<Bot, 'codeWork' | 'questions'> | null): BotWorkChoices {
    return botWorkChoices(bot, this.deps.getStore()?.getSettings())
  }

  list(): Bot[] {
    return this.deps.getStore()?.getBots() ?? []
  }

  /** The list with the levels that are on the disk: one still being saved gives nobody anything yet. */
  private listAsSaved(): Bot[] {
    const { beforeSharesWrite: before } = this
    return before
      ? this.list().map((bot) => (bot.id === before.id ? withShareLevelsOf(bot, before) : bot))
      : this.list()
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
      const bot = await knownBotPicture(this.deps, home)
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
      bots: this.list().map((bot) => {
        const belongsTo = this.oldOwners.nameOf(bot.id)
        if (belongsTo === undefined) {
          return bot
        }
        const waitsForTool = belongsTo ? undefined : this.oldOwners.heldBy(bot.id)
        return { ...bot, belongsTo, waitsForTool }
      }),
      botsEnabled: this.enabled(),
      hideBotCreatedWorkspaces: this.deps.getStore()?.getUI?.().hideBotCreatedWorkspaces !== false
    }
  }

  private readonly specialties = new Map<string, BotSpecialty>()

  async roster() {
    return readBotRoster(this.list(), this.deps.filesystem, this.deps.botsRoot(), this.specialties)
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

  /** Bots that move here from another computer. */
  readonly arrivals = botArrivals(
    () => ({ ...this.deps, newOwnerCame: () => this.oldOwners.settle() }),
    (work) => this.serialize(() => work(requireBotStore(this.deps.getStore())))
  )

  /** Bots that go to another computer. */
  readonly departures = botDepartures(
    () => ({ ...this.deps, shareRoles: this.shareRoles }),
    (work) => this.serialize(() => work(requireBotStore(this.deps.getStore())))
  )

  /** Bots on this computer that are still another account's. */
  readonly oldOwners = botOldOwners(
    () => this.deps,
    (work) => this.serialize(() => work(requireBotStore(this.deps.getStore())))
  )

  /** Bots here that their owner offers to somebody else. */
  readonly ownerOffers = botOwnerOffers(
    () => this.deps,
    (work) => this.serialize(() => work(requireBotStore(this.deps.getStore()))),
    (botId, offerId) => this.departures.stop(botId, offerId)
  )

  movedWith = (move: BotMoveIdentity): Bot | undefined =>
    botMovedWith(
      requireBotStore(this.deps.getStore()),
      this.deps.connectorCloud?.()?.signedInAccount() ?? null,
      move
    )

  /** Moves that this desktop drove, whose sign-ins may not have gone along yet. */
  readonly handOvers = {
    all: () => this.deps.getStore()?.parts.bots.getBotHandOvers() ?? [],
    save: (moveId: string, row?: BotHandOver) =>
      this.serialize(async () => {
        const store = requireBotStore(this.deps.getStore())
        store.parts.bots.saveBotOfferRow('botHandOver', moveId, row)
        await persistBotStore(store)
      })
  }

  /** The bots that Orca may start something in by itself. */
  readonly restingHere = (): Bot[] => {
    const leaving = this.departures.leaving()
    return leaving.size ? this.list().filter(({ id }) => !leaving.has(id)) : this.list()
  }

  /** The new bot with its home written, not yet saved; run inside the queue. */
  private async makeBot(
    store: BotStore,
    input: BotCreateParams,
    origin: BotOrigin = {},
    checkpoint?: BotAllocationCheckpoint
  ): Promise<Bot> {
    const name = freeBotName(store.getBotsIncludingPending(), input.name)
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

  saveSharedPrimary(edit: SharedPrimaryEdit) {
    return this.serialize(() => saveSharedPrimary(this, this.deps, edit))
  }

  /** A function reads the bot as saved, inside the queue, so a concurrent edit is not lost. */
  update(botId: string, edit: BotEdit): Promise<Bot> {
    return this.serialize(async () => {
      const store = requireBotStore(this.deps.getStore())
      const stored = requireStoredBot(store, botId)
      // Saving writes its folder again, which may be in the Trash by now.
      if (stored.deleting) {
        throw new Error('bot_not_found')
      }
      const home = await readBotHomePicture(this.deps, stored)
      const updates = typeof edit === 'function' ? edit(home.bot) : edit
      if (updates === null) {
        return home.bot
      }
      const pictureChoice = [updates.avatar, updates.avatarColor, updates.avatarOutfit].some(
        (value) => value !== undefined
      )
      const bot =
        updates.avatar !== undefined
          ? await botForManualPicture(this.deps, home, () => store.getFolderWorkspaces())
          : pictureChoice
            ? await knownBotPicture(this.deps, home)
            : home.bot
      if (updates.name !== undefined) {
        assertBotNameFree(store.getBotsIncludingPending(), updates.name, botId)
      }
      const updated: Bot = {
        ...releaseFallbackHoldsOnAgentChange(bot, applyBotUpdates(bot, updates)),
        updatedAt: Date.now()
      }
      // A change and restore still supersede the previous Home choice if chat sync was offline.
      if (
        (updates.agent !== undefined || updates.launch !== undefined) &&
        !sameBotAgentSetup(bot, updated)
      ) {
        updated.launchRevision = (bot.launchRevision ?? 0) + 1
      }
      // Any picture, color or outfit choice counts, even one that sets the same value again. Every other edit
      // keeps the highest revision seen, so rewriting bot.json from a record that lost it can't lower it.
      if (pictureChoice) {
        delete updated.generatedOverMascot
        updated.avatarRevision = (bot.avatarRevision ?? 0) + 1
      }
      const next = stampBotLinkOwners(bot, updated, () => this.deps.accountUserId?.() ?? null)
      if (home.known || pictureChoice) {
        await writeBotHome(this.deps.filesystem, botHomeFolder(next, this.deps.botsRoot()), next)
        this.specialties.delete(bot.id)
      }
      if (next.name !== bot.name) {
        store.updateFolderWorkspace(bot.folderWorkspaceId, { name: next.name })
      }
      store.saveBot(next)
      if (updates.shares) {
        await this.persistShares(store, stored)
        this.shareRoles.sharesSaved(bot.id, bot.shares, next.shares)
      }
      recordSeatEdits(this, bot, next)
      this.shareRoles.botSaved(bot, next, () => persistBotStore(store))
      this.shareNames.saved(bot, next)
      this.deps.notifyBotsWritten(next.name !== bot.name)
      if (next.agent !== bot.agent) {
        this.deps.botAgentChanged?.(next)
      }
      return next
    })
  }

  /** Once what was changed of the bots is on disk. */
  written = (): Promise<void> => persistBotStore(requireBotStore(this.deps.getStore()))

  /** Resolves once no changed share list still waits for the disk: a hello before that could name a
   *  share a crash takes back. */
  async sharesSaved(): Promise<void> {
    while (this.sharesWrite) {
      await this.sharesWrite
    }
  }

  /** A refused write restores the record, so a retried removal still ends the person's access. */
  private async persistShares(store: BotStore, before: Bot): Promise<void> {
    const write = Promise.withResolvers<void>()
    this.sharesWrite = write.promise
    this.beforeSharesWrite = before
    try {
      await persistBotStore(store)
    } catch (error) {
      store.saveBot(before)
      throw error
    } finally {
      this.sharesWrite = null
      this.beforeSharesWrite = null
      write.resolve()
    }
  }

  /** Marks an invite whose email went out. In memory at once and on disk with the next save, so a
   *  failed write never calls it unsent. */
  shareEmailed(botId: string, shareId: string, at: number): Promise<void> {
    const mark = () => {
      const store = this.deps.getStore()
      const bot = store?.getBots().find((entry) => entry.id === botId)
      if (store && bot?.shares) {
        store.saveBot({ ...bot, shares: withBotSharesEmailed(bot.shares, new Set([shareId]), at) })
        this.deps.notifyBotsWritten(false)
      }
    }
    mark()
    // Again after a change already under way, which saves over it.
    return this.serialize(async () => mark())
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
    return this.avatarUploads.setImage(botId, png, expectedAvatarRevision, expectedAvatarEpoch)
  }

  /** The uploaded picture's PNG and stored avatar label, read lock-free unless that bot's avatar is mid-write. */
  readAvatarUpload(botId: string): Promise<{ png: Buffer | null; avatar: string | null }> {
    return this.avatarUploads.read(botId)
  }

  /** The uploaded picture's PNG; null when the bot shows a mascot, an emoji or its initial. */
  readAvatarImage(botId: string): Promise<Buffer | null> {
    return this.readAvatarUpload(botId).then((upload) => upload.png)
  }

  /** Not a user edit: the Chat module names that person's Home Chat and its agent. Throws
   *  bot_not_shared, writing nothing, once a teammate's share is gone. */
  setHome(id: string, of: BotHomeOf, home: BotHomeSave, agent?: BotHomeAgentUpdate): Promise<Bot> {
    return this.serialize(async () => {
      const store = requireBotStore(this.deps.getStore())
      const { previous, next } = await saveBotHomeChange(this.deps, store, id, of, home, agent)
      recordSeatEdits(this, previous, next)
      // Its owner may have picked another agent or model in the chat itself.
      this.shareRoles.botSaved(previous, next, () => persistBotStore(store))
      this.shareNames.saved(previous, next)
      this.deps.notifyBotsWritten(false)
      if (next.agent !== previous.agent) {
        this.deps.botAgentChanged?.(next)
      }
      return next
    })
  }

  /** Not a user edit: a chat was cleared in place, which begins again the Home it is. */
  homeCleared = (chat: ClearedBotChat) => this.serialize(() => saveClearedHome(this.deps, chat))

  /** Not a user edit: the mode each of Default bots' Home chats now follows, by bot. */
  setHomePermissionFollowed(changes: ReadonlyMap<string, BotHomeFollowChanges>): Promise<void> {
    return this.serialize(async () => saveHomePermissionFollowed(this.deps, changes))
  }

  /** For a delete: in the record only and on the disk, as its folder may be another bot's or gone. */
  setDeleting(botId: string, state: Pick<Bot, 'paused' | 'deleting'>): Promise<void> {
    return this.serialize(async () => {
      const store = requireBotStore(this.deps.getStore())
      store.saveBot({ ...requireStoredBot(store, botId), ...state, updatedAt: Date.now() })
      this.deps.notifyBotsWritten(false)
      await persistBotStore(store)
    })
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

  /** `moved`: the bot lives on, on another computer. */
  delete(
    params: BotDeleteParams,
    includePending = false,
    { moved = false } = {}
  ): Promise<{ deleted: boolean }> {
    const { botId, deleteFolder } = params
    return this.serialize(async () => {
      const store = requireBotStore(this.deps.getStore())
      const bot = requireStoredBot(store, botId, includePending)
      const folderPath = botHomeFolder(bot, this.deps.botsRoot())
      if (deleteFolder) {
        await assertBotOwnsHome(this.deps.filesystem, folderPath, botId)
      }
      // After the checks that refuse a delete; a failure leaves the bot, and its logins, to retry.
      await this.deps.forgetLogins?.(botId)
      // First, so none starts a run in a workspace being torn down; a failure leaves the bot to retry.
      await this.deps.deleteBotAutomations(botId)
      // Before its workspace goes, so its group turns freeze and a room it anchored moves.
      await this.deps.leaveBotGroups?.(botId)
      // Missing after a by-hand removal or an earlier failed delete; either way, go on.
      const workspace = findBotDeleteWorkspace(store, bot, folderPath, includePending)
      if (workspace) {
        // Stops the workspace's processes, which could otherwise hold the folder open.
        await this.deps.deleteFolderWorkspace(workspace.id)
      }
      await suspendBotOwnSkillsSync(botId, folderPath, async () => {
        if (deleteFolder) {
          // Before the record goes, so a failed removal can be retried.
          await this.deps.filesystem.removeTree(folderPath)
        }
        store.removeBot(bot)
        const account = this.deps.connectorCloud?.()?.signedInAccount()
        const mark =
          store.parts.bots.getBotOfferRow('botMark', bot.id) ?? (account && { account, mark: '' })
        if (mark) {
          // The cloud keeps a bot that ever moved until it hears that a person deleted it. Without a
          // mark it may have one that this computer hasn't heard of, and names it then.
          store.parts.bots.saveBotOfferRow('botMark', bot.id, { ...mark, deleted: true })
        }
      })
      this.specialties.delete(bot.id)
      this.avatarUploads.forget(bot.id)
      await persistBotStore(store)
      notifyLocalBotOwnershipGone(bot.folderWorkspaceId)
      await this.shareRoles
        .saveTeams(new Map([[bot.id, null]]), moved ? bot.id : undefined, moved ? undefined : bot)
        .catch((error: unknown) => console.warn('[bots] a deleted bot’s team stayed', error))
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
