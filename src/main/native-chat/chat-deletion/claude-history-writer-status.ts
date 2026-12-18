// Confirm a saved Claude transcript is idle using the CLI inventory for its config homes.
import { runProcess } from '@orca/process-host'
import { basename, dirname, isAbsolute } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import {
  encodeClaudeProjectPaths,
  isClaudeProjectOwnBucketName
} from '../../ai-vault/scanners/claude/claude-project-dir-encoding'
import { isWslUncPath } from '../../../shared/file-access/wsl-paths'

const INVENTORY_TIMEOUT_MS = 15_000
const ActiveSessions = lazyZodSchema(() =>
  z.array(z.object({ sessionId: z.string().min(1), cwd: z.string().refine(isAbsolute) }))
)

export async function claudeHistoryWriterAbsent(
  program: string,
  configHomes: readonly string[],
  filePath: string,
  sessionId: string
): Promise<boolean> {
  const matchCase = (name: string) => (process.platform === 'win32' ? name.toLowerCase() : name)
  const bucket = matchCase(basename(dirname(filePath)))
  const checks = await Promise.all(
    configHomes.map(async (home) => {
      try {
        if (isWslUncPath(home)) {
          return false
        }
        const result = await runProcess({
          program,
          args: ['agents', '--json'],
          cwd: home,
          env: { ...process.env, CLAUDE_CONFIG_DIR: home },
          timeoutMs: INVENTORY_TIMEOUT_MS
        })
        if (result.code !== 0 || result.timedOut || result.outputTruncated) {
          return false
        }
        const sessions = ActiveSessions.safeParse(JSON.parse(result.stdout))
        return (
          sessions.success &&
          sessions.data.every(
            (entry) =>
              entry.sessionId.toLowerCase() !== sessionId.toLowerCase() &&
              // Claude versions that leave an older ID after /clear can still write in this bucket.
              !encodeClaudeProjectPaths(entry.cwd).some((path) =>
                isClaudeProjectOwnBucketName(bucket, matchCase(path))
              )
          )
        )
      } catch {
        return false
      }
    })
  )
  return checks.length > 0 && checks.every(Boolean)
}
