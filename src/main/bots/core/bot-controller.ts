import { sameBotAgentSetup } from '#shared/bots/settings/bot-agent-setup'
import {
  applyExternalReachPolicy,
  evaluateExternalReachAutoDowngrade,
  type BotExternalReachContext,
  type BotExternalReachReason
} from '#shared/bots/permissions/bot-external-reach-policy'
import { botDeclaredPermissionModes } from '../bot-permission-mode'
import { BotExternalReachTracker } from './bot-external-reach-queue'
import { withBotSharesEmailed } from '#shared/bots/sharing/bot-team-shares'
import { botWorkChoices, type BotWorkChoices } from '#shared/bots/settings/bot-work-choices'
import { notifyLocalBotOwnershipGone } from '../../persistence/window-ownership-item-gone'
import { BotShareNameChanges } from '../sharing/bot-share-name-changes'
import { BotShareRoles } from '../team-share/bot-share-roles'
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
  /** Auto-downgraded to Ask for approval on external reach: existing Home chats follow. */
  botPermissionChanged?: (bot: Bot) => void
  /** Out-of-record external reach for a bot (enabled external-input automations, local iMessage). */
  externalReachContext?: (botId: string) => BotExternalReachContext
  /** Writes down that its chat app logins go; while the bot is being deleted, no new one is let in. */
  forgetLogins?: (botId: string) => Promise<void>
  /** Takes the bot out of every group room, as removing it from each would. */
  leaveBotGroups?: (botId: string) => Promise<void>
  botsRoot: () => string
  /** App-owned folder for the bots' drawn Slack icons, outside their homes. */
  slackIconsRoot: () => string
  /** Where shares come from and their roles (bot-share-roles.ts). */
  shareRolesFile: () => string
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
  private deletingBotId: string | null = null
  private readonly avatarUploads: BotAvatarUploadGate<BotStore>
  private readonly externalReach = new BotExternalReachTracker()

  /** Each bot's MEMORY.md as Orca last recorded it: turn ends restore against it, Forget edits it. */
  readonly memory: BotMemoryRecord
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
      bots: () => this.list(),
      changed: () => deps.notifyBotsWritten(false),
      ...(deps.accountUserId ? { account: deps.accountUserId } : {})
    })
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

  /** Out-of-record external reach for host answers (never saved to disk). */
  hostExternalReachFor(botId: string): Bot['hostExternalReach'] {
    const reach = this.deps.externalReachContext?.(botId)
    const externalAutomations = reach?.hasExternalAutomations === true
    const imessage = reach?.imessageConnected === true
    return externalAutomations || imessage
      ? {
          ...(externalAutomations ? { externalAutomations: true } : {}),
          ...(imessage ? { imessage: true } : {})
        }
      : undefined
  }

  /** Marks or clears an in-flight out-of-record reach gain before its sync executes. */
  setPendingExternalReach(botId: string, source: BotExternalReachReason, pending: boolean): void {
    this.externalReach.setPending(botId, source, pending)
  }

  /** Re-evaluates external-reach permission policy when an out-of-record reach source changes. */
  syncExternalReach(
    botId: string,
    change: { gained?: BotExternalReachReason }
  ): Promise<Bot | null> {
    // Avoid re-entering the serialized queue while `delete(botId)` is tearing down that bot's automations.
    if (this.deletingBotId === botId) {
      return Promise.resolve(null)
    }
    this.externalReach.enqueueGain(botId, change.gained)
    return this.serialize(async () => {
      const store = this.deps.getStore()
      if (!store) {
        this.externalReach.consumeGain(botId, change.gained)
        return null
      }
      return this.reconcileExternalReachNow(store, botId, change)
    })
  }

  private reconcileExternalReachNow(
    store: BotStore & Partial<Pick<RuntimeStore, 'getSettings'>>,
    botId: string,
    change: { gained?: BotExternalReachReason; allowDeleting?: boolean }
  ): Bot | null {
    const stored = (change.allowDeleting ? store.getBotsIncludingPending() : store.getBots()).find(
      (entry) => entry.id === botId
    )
    if (!stored || (!change.allowDeleting && stored.deleting)) {
      this.externalReach.consumeGain(botId, change.gained)
      return null
    }
    const { previousContext, nextContext } = this.externalReach.resolveSync(
      botId,
      this.deps.externalReachContext?.(botId),
      change.gained
    )
    const settings = store.getSettings?.() ?? null
    const policy = evaluateExternalReachAutoDowngrade({
      previous: stored,
      next: stored,
      settings,
      declaredModes: botDeclaredPermissionModes(settings, stored.agent),
      previousContext,
      nextContext
    })
    const next = applyExternalReachPolicy(stored, policy)
    const changed =
      next.permissionMode !== stored.permissionMode ||
      next.allowExternalFullAccess !== stored.allowExternalFullAccess ||
      JSON.stringify(next.externalReachAutoDowngradeNotice) !==
        JSON.stringify(stored.externalReachAutoDowngradeNotice)
    if (!changed) {
      return stored
    }
    const saved: Bot = { ...next, updatedAt: Date.now() }
    store.saveBot(saved)
    this.deps.notifyBotsWritten(false)
    if (policy.downgraded) {
      this.deps.botPermissionChanged?.(saved)
    }
    return saved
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
    const allocated = {
      ...draft,
      ...(await allocateBotHome(this.deps, store, draft, input, checkpoint))
    }
    const settings = this.deps.getStore()?.getSettings?.() ?? null
    const policy = evaluateExternalReachAutoDowngrade({
      previous: null,
      next: allocated,
      explicitPermissionMode: input.permissionMode,
      settings,
      declaredModes: botDeclaredPermissionModes(settings, allocated.agent)
    })
    const bot = applyExternalReachPolicy(allocated, policy)
    this.externalReach.seed(bot.id)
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
      const applied = applyBotUpdates(bot, updates)
      const { previousContext, nextContext } = this.externalReach.resolveUpdate(
        bot.id,
        this.deps.externalReachContext?.(bot.id)
      )
      const settings = this.deps.getStore()?.getSettings?.() ?? null
      const policy = evaluateExternalReachAutoDowngrade({
        previous: bot,
        next: applied,
        explicitPermissionMode: updates.permissionMode,
        dismissNotice: updates.dismissExternalReachAutoDowngradeNotice === true,
        settings,
        declaredModes: botDeclaredPermissionModes(settings, applied.agent),
        previousContext,
        nextContext
      })
      const updated: Bot = {
        ...applyExternalReachPolicy(applied, policy),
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
      }
      this.shareNames.saved(bot, next)
      this.deps.notifyBotsWritten(next.name !== bot.name)
      if (next.agent !== bot.agent) {
        this.deps.botAgentChanged?.(next)
      }
      if (policy.downgraded) {
        this.deps.botPermissionChanged?.(next)
      }
      return next
    })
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

  /** For a delete: in the record only and on the disk, as its folder may be another bot's or gone. */
  setDeleting(botId: string, state: Pick<Bot, 'paused' | 'deleting'>): Promise<void> {
    return this.serialize(async () => {
      const store = requireBotStore(this.deps.getStore())
      store.saveBot({ ...requireStoredBot(store, botId), ...state, updatedAt: Date.now() })
      this.deps.notifyBotsWritten(false)
      if (state.deleting === undefined) {
        this.reconcileExternalReachNow(store, botId, {})
      }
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

  delete(params: BotDeleteParams, includePending = false): Promise<{ deleted: boolean }> {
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
      let automationsTouched = false
      try {
        this.deletingBotId = botId
        try {
          automationsTouched = true
          await this.deps.deleteBotAutomations(botId)
        } finally {
          this.deletingBotId = null
        }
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
      } catch (error) {
        // Reconcile surviving bot's reach if automations were removed before a later delete step failed.
        if (automationsTouched) {
          this.reconcileExternalReachNow(store, botId, { allowDeleting: true })
        }
        throw error
      }
      this.specialties.delete(bot.id)
      this.avatarUploads.forget(bot.id)
      this.externalReach.forget(bot.id)
      await persistBotStore(store)
      notifyLocalBotOwnershipGone(bot.folderWorkspaceId)
      await this.shareRoles
        .saveTeams(new Map([[bot.id, null]]))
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
