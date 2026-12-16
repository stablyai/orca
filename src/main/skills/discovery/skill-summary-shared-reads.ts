import { readSkillSummary } from './skill-discovery-summary'

/** Provider roots often link one library: each file is read once per discovery, not once per root. */
export type SkillSummaryReads = Map<string, ReturnType<typeof readSkillSummary>>

export async function readSharedSkillSummary(
  reads: SkillSummaryReads,
  canonicalSkillFilePath: string,
  skillFilePath: string
): ReturnType<typeof readSkillSummary> {
  const read = reads.get(canonicalSkillFilePath) ?? readSkillSummary(canonicalSkillFilePath)
  reads.set(canonicalSkillFilePath, read)
  const shared = await read
  if (shared) {
    return shared
  }
  // A failed read is not shared: a later root retries it, and one with another path reads that.
  if (reads.get(canonicalSkillFilePath) === read) {
    reads.delete(canonicalSkillFilePath)
  }
  return skillFilePath === canonicalSkillFilePath ? null : readSkillSummary(skillFilePath)
}
