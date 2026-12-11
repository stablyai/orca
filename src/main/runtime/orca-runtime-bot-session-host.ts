import type { Bot } from '../../shared/bot-types'
import { createBotLookupIndex } from '../../shared/bots/bot-lookup-index'
import type { BotWorkspacePlace } from '../../shared/bots/bot-spawned-agent-mute'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../shared/execution-host/execution-host'
import { loadedBotGroupHomeFolderIds } from '../bots/bot-group-runtime-slot'
import { mergeBotEffectiveSkillRepoIds } from '../bots/bot-project-runtime-env'
import { botLinkedSkillsFolder } from '../bots/bot-skill-projects'
import { readHostBotWorkspacePlace } from '../bots/bot-workspace-place'
import type { AdmittedMessage } from '../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import type { BotSessionHostBootstrapContext } from './agent-session/installation/runtime-bot-session-host-deps'
import type { OrcaRuntimeService } from './orca-runtime'
import { OrcaRuntimeWithBots } from './orca-runtime-bots'

/** The bot side of the structured chat host and phone attention, layered on the bots it reads. */
export abstract class OrcaRuntimeWithBotSessionHost extends OrcaRuntimeWithBots {
  protected abstract scrubBotToolSecrets(bot: Bot): Promise<void>

  private readonly wiredBotLookup = createBotLookupIndex(() => this.wiredBots())

  /** The linked-project skills folder every chat of the bot homed at this workspace loads. */
  botLinkedSkillsFolderOfHome(workspaceId: string | null | undefined): string | null {
    const bot = this.wiredBotLookup.byHome(workspaceId)
    if (!bot) {
      return null
    }
    const effective = this.store
      ? mergeBotEffectiveSkillRepoIds(bot, this.store)
      : (bot.skillProjects ?? [])
    // Unlinking every project hides its skills at once, before the folder's links are removed.
    return effective.length > 0 ? botLinkedSkillsFolder(bot.id) : null
  }

  /** The bots on this host's store, read per call. */
  protected wiredBots(): readonly Bot[] {
    return this.store?.getBots?.() ?? []
  }

  /** Primitives passed into the lazy structured-session bootstrap to build bot host/attention deps. */
  protected botSessionHostBootstrapContext(): BotSessionHostBootstrapContext {
    return {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this abstract base is only ever instantiated as OrcaRuntimeService, its sole concrete subclass.
      runtime: this as unknown as OrcaRuntimeService,
      getStore: () => this.store,
      wiredBotsByHome: (workspaceId) => this.wiredBotLookup.byHomeList(workspaceId),
      scrubBotToolSecrets: (bot) => this.scrubBotToolSecrets(bot),
      onChatMessageAdmitted: (message) => this.onChatMessageAdmitted(message),
      teammateListsChat: (sessionId, workspaceId) => this.teammateListsChat(sessionId, workspaceId)
    }
  }

  abstract onChatMessageAdmitted(message: AdmittedMessage): void

  abstract isWorkspaceNotificationMuted(workspaceId: string): boolean

  readBotWorkspacePlace(
    workspaceId: string,
    executionHostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
  ): BotWorkspacePlace {
    return readHostBotWorkspacePlace(this.store, workspaceId, executionHostId, () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this abstract base is only ever instantiated as OrcaRuntimeService.
      loadedBotGroupHomeFolderIds(this as unknown as OrcaRuntimeService)
    )
  }
}
