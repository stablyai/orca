// Creates a bot from a reviewed share link after verifying the link still serves that version;
// creates the record first so failures while writing files or paused schedules can delete it.
import { mascotAvatar } from '../../../shared/bot-avatar'
import type { Bot } from '../../../shared/bot-types'
import type { BotDefaultAgentSettings } from '../../../shared/bots/bot-agent-choices'
import type { BotPackagePlan, BotPackageV1 } from '../../../shared/bots/bot-package'
import type { BotCreateParams } from '../../../shared/rpc-contract/bots-params'
import type { BotController } from '../bot-controller'
import { resolveBotCreateDefaults } from '../bot-new-record'
import {
  applyBotPackage,
  type BotPackageApplyDeps,
  type BotPackageSetup
} from '../bot-package-apply'
import { recipientFiles, recipientPlan } from './bot-share-receive'
import type { BotRecipientContent } from './bot-share-recipient'

export type BotShareCreateParams = BotCreateParams & {
  fromShare: NonNullable<BotCreateParams['fromShare']>
}

export type BotShareCreateDeps = BotPackageApplyDeps & {
  bots: Pick<BotController, 'create' | 'delete' | 'setAvatarImage'>
  /** The reviewed content, once the link is checked to still serve it; throws the receive errors. */
  reviewed: (reviewId: string) => Promise<BotRecipientContent>
  getSettings?: () => BotDefaultAgentSettings | null | undefined
}

/** What the sharer's bot used that this owner sets up themselves. The note is the sharer's own words. */
function sharedSetup(sharedBy: string | null, plan: BotPackagePlan): BotPackageSetup {
  return {
    sharedBy,
    connectors: plan.connectors,
    toolsToSignIn: plan.tools.map((tool) => tool.name),
    schedulesOff: plan.schedules.map((schedule) => schedule.name),
    eventsSuggested: plan.eventSuggestions.map(({ name, source, event }) => ({
      name,
      source,
      event
    })),
    ...(plan.setupNote ? { sharerNote: plan.setupNote } : {})
  }
}

/** The shared mascot's tile color and outfit, for a client from before shared looks, which sends the mascot
 *  alone; a newer one sends the look it shows (`lookSent`). */
export function lookForOlderClient(
  params: Pick<BotCreateParams, 'avatar'>,
  fromShare: Pick<BotShareCreateParams['fromShare'], 'lookSent'>,
  shared: Pick<BotPackageV1, 'avatar'>
): Pick<BotCreateParams, 'avatarColor' | 'avatarOutfit'> {
  const avatar = shared.avatar && 'mascot' in shared.avatar ? shared.avatar : null
  if (fromShare.lookSent || !avatar || params.avatar !== mascotAvatar(avatar.mascot)) {
    return {}
  }
  return {
    ...(avatar.color ? { avatarColor: avatar.color } : {}),
    ...(avatar.outfit ? { avatarOutfit: avatar.outfit } : {})
  }
}

export async function createBotFromShare(
  deps: BotShareCreateDeps,
  input: BotShareCreateParams
): Promise<Bot> {
  const { fromShare, ...params } = input
  const recipient = await deps.reviewed(fromShare.reviewId)
  const resolved = resolveBotCreateDefaults(params, deps.getSettings?.(), undefined, {
    fromShare: true
  })
  const plan = recipientPlan(recipient, { agent: resolved.agent, toolIds: fromShare.toolIds })
  const { source } = recipient
  const bot = await deps.bots.create(
    { ...lookForOlderClient(resolved, fromShare, recipient.bot), ...resolved },
    {
      sharedFrom: {
        shareId: source.shareId,
        packageId: source.packageId,
        versionId: source.versionId,
        sharedBy: source.publisher,
        sharedAt: source.publishedAt
      }
    }
  )
  return applyBotPackage(
    deps,
    bot,
    {
      files: recipientFiles(recipient, plan),
      tools: plan.tools,
      schedules: plan.schedules,
      setup: sharedSetup(source.publisher, plan)
    },
    // A picture the owner picked in New bot replaces the shared one.
    async (made) =>
      !params.avatar && recipient.avatarBase64
        ? await deps.bots.setAvatarImage(made.id, Buffer.from(recipient.avatarBase64, 'base64'))
        : made
  )
}
