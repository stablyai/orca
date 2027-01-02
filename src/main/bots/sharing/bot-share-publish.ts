// Candidate validation, package lookup, and archive upload for publishing or updating a bot share.
import type { Bot } from '../../../shared/bot-types'
import { BOT_SHARE_ERRORS } from '../../../shared/bots/sharing/bot-share-errors'
import { botPackageName } from '../../../shared/bots/sharing/bot-share-status'
import type { SkillCloudOperation } from '../../../shared/skills/sharing/skill-cloud-contract'
import type { NotedCandidate } from './bot-package-export'
import type { BotCloudVersion, BotShareClient } from './bot-share-client'
import type { BotSharePublishStep } from './bot-share-failure'

export async function publishBotShareCandidate(
  client: BotShareClient,
  bot: Bot,
  candidate: NotedCandidate,
  onStep: (step: BotSharePublishStep) => void
): Promise<SkillCloudOperation<BotCloudVersion>> {
  const secrets = candidate.content.flags.filter((flag) => flag.kind === 'secret')
  if (secrets.length > 0) {
    const inNote = secrets.every((flag) => flag.where === 'bot.json#setupNote')
    throw new Error(inNote ? BOT_SHARE_ERRORS.noteSecret : BOT_SHARE_ERRORS.blocked)
  }
  onStep('lookup')
  const found = await client.findPackageId(botPackageName(bot.id))
  if (found.status !== 'ok') {
    return found
  }
  // The package id is in the archive: a package made since this preview means building it again.
  if (found.value !== null && found.value !== candidate.summary.packageId) {
    throw new Error(BOT_SHARE_ERRORS.prepareAgain)
  }
  onStep('upload-init')
  const version = await client.publishVersion({
    packageId: candidate.summary.packageId,
    archivePath: candidate.archivePath,
    archiveSha256: candidate.summary.archiveSha256,
    compressedBytes: candidate.summary.compressedBytes,
    onStep
  })
  if (version.status === 'ok' && version.value.packageDigest !== candidate.summary.botDigest) {
    throw new Error('bot-cloud-published-version-mismatch')
  }
  return version
}
