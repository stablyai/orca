import { sameBotAgentSetup } from '#shared/bots/settings/bot-agent-setup'
import { withBotSharesEmailed } from '#shared/bots/sharing/bot-team-shares'
import { botWorkChoices, type BotWorkChoices } from '#shared/bots/settings/bot-work-choices'
import { profileStateWriterFailureOutcome } from '../../persistence/profile-state/writer/profile-state-writer-errors'
import { notifyLocalBotOwnershipGone } from '../../persistence/window-ownership-item-gone'
import { BotShareNameChanges } from '../sharing/bot-share-name-changes'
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
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { botOfferCreation } from '../requests/bot-offer-creation'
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

// A lost acknowledgment with no readable profile must not advertise either choice.
const uncertainSpecialties = new WeakMap<BotStore, Map<string, number>>()

export class BotController {
  // One change at a time: two creates must never write the same home folder.
  private tail: Promise<unknown> = Promise.resolve()
  private pendingSpecialty?: { store: BotStore; confirmed: (bot: Bot) => Bot }
  private sharesWrite: Promise<void> | null = null
  private readonly avatarUploads: BotAvatarUploadGate<BotStore>

  /** Each bot's MEMORY.md as Orca last recorded it: turn ends restore against it, Forget edits it. */
  readonly memory: BotMemoryRecord
  /** The drawn Slack icons of colored or dressed mascots, kept in Orca's app data. */
  readonly slackIcons: BotSlackIcons

  /** Fires when a teammate Home's title changes (bot-share-name-changes.ts). */
  readonly shareNames = new BotShareNameChanges()

  constructor(private readonly deps: BotControllerDependencies) {
    this.memory = hostBotMemoryRecord(deps.filesystem)
    this.slackIcons = botSlackIconsOf(this, deps, (work) => this.serialize(work))
    this.avatarUploads = new BotAvatarUploadGate<BotStore>(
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
    const store = this.deps.getStore()
    const bots = store?.getBots() ?? []
    const pending = this.pendingSpecialty
    const visible = pending && pending.store === store ? bots.map(pending.confirmed) : bots
    const uncertain = store && uncertainSpecialties.get(store)
    if (!uncertain?.size) {
      return visible
    }
    return visible.map((bot) => {
      if (uncertain.get(bot.id) !== bot.createdAt) {
        return bot
      }
      const { sharedSpecialty: _text, ...rest } = bot
      return rest
    })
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
      bots: this.list(),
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

  /** A function reads the bot as saved, inside the queue, so a concurrent edit is not lost. */
  update(botId: string, edit: BotEdit): Promise<Bot> {
    return this.serialize(async () => {
      const store = requireBotStore(this.deps.getStore())
      const stored = requireStoredBot(store, botId)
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
      const updated: Bot = { ...applyBotUpdates(bot, updates), updatedAt: Date.now() }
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
      if (updates.sharedSpecialty !== undefined) {
        if (updates.shares) {
          const write = Promise.withResolvers<void>()
          this.sharesWrite = write.promise
          try {
            await this.saveWithSharedSpecialty(store, stored, next)
          } finally {
            this.sharesWrite = null
            write.resolve()
          }
        } else {
          await this.saveWithSharedSpecialty(store, stored, next)
        }
      } else {
        store.saveBot(next)
        if (updates.shares) {
          await this.persistShares(store, stored)
        }
      }
      this.shareNames.saved(bot, next)
      this.deps.notifyBotsWritten(next.name !== bot.name)
      if (next.agent !== bot.agent) {
        this.deps.botAgentChanged?.(next)
      }
      return next
    })
  }

  private async saveWithSharedSpecialty(store: BotStore, previous: Bot, next: Bot): Promise<void> {
    // Paired pulls can read during the disk write. Hide only this tentative choice.
    const tentative = (current: Bot) =>
      current.id === next.id &&
      current.createdAt === next.createdAt &&
      current.sharedSpecialtyRevision === next.sharedSpecialtyRevision &&
      current.sharedSpecialty === next.sharedSpecialty
    const confirmed = (current: Bot): Bot => {
      if (!tentative(current)) {
        return current
      }
      const { sharedSpecialty: _text, sharedSpecialtyRevision: _revision, ...rest } = current
      return {
        ...rest,
        ...(previous.sharedSpecialty && { sharedSpecialty: previous.sharedSpecialty }),
        ...(previous.sharedSpecialtyRevision !== undefined && {
          sharedSpecialtyRevision: previous.sharedSpecialtyRevision
        })
      }
    }
    try {
      const saved = await store.runDurableMutation(() => {
        if (!store.getBots().includes(previous)) {
          return { value: false, persist: false }
        }
        this.pendingSpecialty = { store, confirmed }
        store.saveBot(next)
        return {
          value: true,
          writtenHostIds: [],
          rollbackOnIndeterminate: true,
          rollback: () => {
            const current = store.getBots().find(tentative)
            if (current) {
              store.saveBot(confirmed(current))
            }
          }
        }
      })
      if (!saved) {
        throw new Error('bot_shared_specialty_changed')
      }
      uncertainSpecialties.get(store)?.delete(next.id)
    } catch (error) {
      if (!this.pendingSpecialty || profileStateWriterFailureOutcome(error) !== 'indeterminate') {
        throw error
      }
      const uncertain = uncertainSpecialties.get(store) ?? new Map<string, number>()
      const wasUncertain = uncertain.get(next.id) === next.createdAt
      uncertainSpecialties.set(store, uncertain)
      uncertain.set(next.id, next.createdAt)
      const outcome = await store.parts?.bots
        ?.reconcileSharedSpecialty?.(previous, next)
        .catch(() => undefined)
      if (!outcome || (wasUncertain && outcome === 'unchanged')) {
        this.deps.notifyBotsWritten(false)
        throw new Error('bot_shared_specialty_unconfirmed', { cause: error })
      }
      uncertain.delete(next.id)
      if (outcome === 'unchanged') {
        throw error
      }
    } finally {
      this.pendingSpecialty = undefined
    }
  }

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
    try {
      await persistBotStore(store)
    } catch (error) {
      store.saveBot(before)
      throw error
    } finally {
      this.sharesWrite = null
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
      })
      this.specialties.delete(bot.id)
      this.avatarUploads.forget(bot.id)
      await persistBotStore(store)
      notifyLocalBotOwnershipGone(bot.folderWorkspaceId)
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
