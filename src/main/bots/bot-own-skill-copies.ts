// Coordinates batched staging, O(1) manifest persistence, and fallback linking for Orca-managed
// real directory copies of a bot's own skills under `.agents/skills` on Windows Antigravity.
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { BOT_OWN_SKILLS_FOLDER } from '../../shared/bots/bot-package'
import { commitManagedSkillCopies, type StagedManagedSkillCopy } from './bot-skill-copy-commit'
import type { ManagedSkillCopyMap } from './bot-skill-copy-manifest'
import { prepareManagedSkillCopy } from './bot-skill-copy-prepare'
import { removeStagedDirContained } from './bot-skill-copy-staging-guard'
import { normalizeSkillEntryKey, SKILL_COPY_LIMITS } from './bot-skill-copy-tree'

export { prepareManagedSkillCopy, type PrepareManagedCopyResult } from './bot-skill-copy-prepare'
export { pruneOrphanedSkillCopies } from './bot-skill-copy-staging-guard'

// Flushing once staged bytes reach 32 MiB keeps peak scratch <= 64 MiB (each valid skill <= 32 MiB)
// while keeping normal launches at O(1) manifest writes.
const MAX_STAGED_BATCH_BYTES = 64 * 1024 * 1024
const FLUSH_STAGED_BATCH_THRESHOLD = MAX_STAGED_BATCH_BYTES - SKILL_COPY_LIMITS.maximumTotalBytes

/** Coordinates batched staging, O(1) manifest persistence, and fallback linking for `.agents/skills`. */
export async function syncManagedAgentSkillsFolder(args: {
  home: string
  realHome: string
  folder: string
  targetDir: string
  skills: readonly { entry: string }[]
  recorded: ManagedSkillCopyMap | null
  manifestDirty: boolean
  copyAgentsFolder: boolean
  platform: NodeJS.Platform
  createLink: (source: string, target: string, entry: string) => Promise<void>
}): Promise<void> {
  const { home, realHome, folder, targetDir, skills, recorded, copyAgentsFolder, platform } = args
  let manifestDirty = args.manifestDirty
  const parentIdentity = await lstat(targetDir, { bigint: true })
    .then((stat) =>
      stat.isDirectory() && !stat.isSymbolicLink() ? { dev: stat.dev, ino: stat.ino } : null
    )
    .catch(() => null)
  const recordedByKey = recorded
    ? new Map(
        [...recorded].map(([name, record]) => [
          normalizeSkillEntryKey(name, platform),
          { name, record }
        ])
      )
    : null
  const stagedCopies: StagedManagedSkillCopy[] = []
  const missingLinks: { source: string; target: string; entry: string }[] = []
  let stagedBytes = 0
  const flushBatch = async () => {
    if (!recorded || !parentIdentity || (stagedCopies.length === 0 && !manifestDirty)) {
      return
    }
    const batch = stagedCopies.splice(0)
    stagedBytes = 0
    await commitManagedSkillCopies({
      home,
      realHome,
      agentSkillsDir: targetDir,
      parentIdentity,
      recorded,
      manifestDirty,
      stagedCopies: batch,
      platform
    })
    manifestDirty = false
  }
  try {
    for (const skill of skills) {
      const source = join(realHome, BOT_OWN_SKILLS_FOLDER, skill.entry)
      const target = join(targetDir, skill.entry)
      const existingRecord = recordedByKey?.get(normalizeSkillEntryKey(skill.entry, platform))
      if (!copyAgentsFolder && existingRecord === undefined) {
        await args.createLink(source, target, skill.entry)
        continue
      }
      if (!recorded || !parentIdentity) {
        console.warn('[bots] skill copy manifest unreadable; skipping sync', folder, skill.entry)
        continue
      }
      try {
        const outcome = await prepareManagedSkillCopy({
          home,
          realHome,
          source,
          agentSkillsDir: targetDir,
          agentSkillsDirIdentity: parentIdentity,
          entry: skill.entry,
          previousName: existingRecord?.name,
          recorded: existingRecord?.record,
          createIfMissing: copyAgentsFolder,
          platform
        })
        if (outcome.status === 'staged') {
          stagedCopies.push(outcome.copy)
          stagedBytes += outcome.copy.totalBytes
          if (stagedBytes >= FLUSH_STAGED_BATCH_THRESHOLD) {
            await flushBatch()
          }
        } else if (outcome.status === 'limit-exceeded') {
          console.warn(
            '[bots] skill copy skipped: exceeds size or file limits',
            folder,
            skill.entry
          )
        } else if (outcome.status === 'unchanged') {
          const nextEntry = outcome.updatedEntry ?? existingRecord?.record
          if (nextEntry && (outcome.updatedEntry || existingRecord?.name !== skill.entry)) {
            if (existingRecord && existingRecord.name !== skill.entry) {
              recorded.delete(existingRecord.name)
            }
            recorded.set(skill.entry, nextEntry)
            manifestDirty = true
          }
        } else if (outcome.status === 'user-owned' || outcome.status === 'missing') {
          if (existingRecord) {
            recorded.delete(existingRecord.name)
            manifestDirty = true
          }
          if (outcome.status === 'missing') {
            missingLinks.push({ source, target, entry: skill.entry })
          }
        }
      } catch (error) {
        console.warn('[bots] a skill copy could not be staged', folder, skill.entry, error)
      }
    }
    await flushBatch()
    for (const link of missingLinks) {
      await args.createLink(link.source, link.target, link.entry)
    }
  } catch (error) {
    console.warn('[bots] skill copies could not be committed', folder, error)
  } finally {
    for (const item of parentIdentity ? stagedCopies : []) {
      if (!item.published) {
        await removeStagedDirContained(
          home,
          realHome,
          targetDir,
          parentIdentity!,
          item.staged,
          item.stagedDirIdentity
        )
      }
    }
  }
}
