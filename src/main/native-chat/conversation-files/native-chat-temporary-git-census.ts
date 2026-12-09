import { lstat } from 'node:fs/promises'
import { isPathInsideOrEqual } from '../../../shared/file-access/cross-platform-path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'

export async function assertTemporaryGitCensusComplete(
  scan: { code: number | null; stderr: string; timedOut?: boolean; outputTruncated?: boolean },
  roots: readonly string[]
): Promise<void> {
  if (!scan.timedOut && !scan.outputTruncated) {
    if ((scan.code === 0 || scan.code === 1) && !scan.stderr.trim()) {
      return
    }
    const lines = scan.stderr.trim().split('\n')
    if (scan.code === 2 && lines.length > 0 && lines.length <= 128) {
      let absent = true
      for (const line of lines) {
        const match = /^rg: (.+): .+ \(os error (?:2|3|20)\)\r?$/.exec(line)
        if (!match || !roots.some((root) => isPathInsideOrEqual(root, match[1]))) {
          absent = false
          break
        }
        const exists = await lstat(match[1]).then(
          () => true,
          (error: unknown) => {
            if (isDefinitiveAbsence(error)) {
              return false
            }
            throw error
          }
        )
        if (exists) {
          absent = false
          break
        }
      }
      if (absent) {
        return
      }
    }
  }
  throw new Error(
    `Complete Git dependency census unavailable (exit=${scan.code}; timeout=${scan.timedOut}; truncated=${scan.outputTruncated}): ${scan.stderr.slice(-500)}`
  )
}
