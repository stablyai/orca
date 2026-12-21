import { runProcess } from '@orca/process-host'
import { realpath } from 'node:fs/promises'
import { basename, isAbsolute, join } from 'node:path'
import { z } from 'zod'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { DiscoveredSkill, SkillFilePreview } from '../../../shared/skills/discovery/skills'
import { stablePathId } from './skill-discovery-classification'

const previewSchema = lazyZodSchema(() =>
  z.object({
    content: z.string().nullable(),
    files: z.array(z.string()).optional(),
    limited: z.boolean()
  })
)

export async function previewSkillFile(
  skill: Pick<DiscoveredSkill, 'id' | 'skillFilePath' | 'directoryPath'>,
  relativePath?: string
): Promise<SkillFilePreview> {
  // Windows canonicalization could wake a mapped WSL share. Only the native reader may touch it.
  if (
    (process.platform === 'win32' && !/^[a-z]:\\/i.test(skill.directoryPath)) ||
    parseWslUncPath(skill.directoryPath) ||
    parseWslUncPath(skill.skillFilePath)
  ) {
    return { content: null }
  }
  const root =
    process.platform === 'win32' ? skill.directoryPath : await realpath(skill.directoryPath)
  const entry = basename(skill.skillFilePath)
  if (entry.toLowerCase() !== 'skill.md' || stablePathId(join(root, entry)) !== skill.id) {
    throw new Error('Skill location changed')
  }
  const { resolveRustSidecarBinary } =
    await import('../../ipc/filesystem/watcher-process/child-lifecycle/rust-sidecar-discovery')
  const binary = await resolveRustSidecarBinary()
  if (!binary || !isAbsolute(binary)) {
    return { content: null }
  }
  const args = ['skill-preview', root, entry]
  if (relativePath !== undefined) {
    args.push(relativePath)
  }
  try {
    // JSON escaping can expand the bounded 1 MiB text and 512 relative paths.
    const result = await runProcess({
      program: binary,
      args,
      maxOutputBytes: 12 * 1024 * 1024,
      timeoutMs: 5000
    })
    if (result.code !== 0 || result.stdoutTruncated) {
      return { content: null }
    }
    return previewSchema.parse(JSON.parse(result.stdout))
  } catch {
    // Older sidecars cannot safely fall back to reopening paths in Node.
    return { content: null }
  }
}
