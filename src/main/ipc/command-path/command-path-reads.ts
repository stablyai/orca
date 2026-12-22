import { access, constants as fsConstants, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import type {
  CliFsReadResult,
  SilentFolderGuard
} from '../../../shared/shell/command-resolution/cli-fs-reads'
import { isRunnableWindowsAppExecutionAlias } from '../../../shared/shell/command-resolution/windows-app-execution-alias'
import { runProbeWithinDeadline, type CoalescedProbes } from '../../git/remotes/coalesced-probe'

export async function isExecutableFile(candidate: string, isWin: boolean): Promise<boolean> {
  try {
    // Follow symlinked CLIs to their real targets.
    const stats = await stat(candidate)
    if (stats.isDirectory()) {
      // PATH directories are not executable files despite their search bit.
      return false
    }
    if (isWin) {
      // Extension membership already enforced by the PATHEXT permutation.
      return stats.isFile()
    }
    await access(candidate, fsConstants.X_OK)
    return true
  } catch (error) {
    return isWin ? isRunnableWindowsAppExecutionAlias(candidate, error) : false
  }
}

/** As long as a directory listing may take: a spun-down disk or an automount answers within it. */
const READ_DEADLINE_MS = 10_000

// Shared by every guard, so all callers wait on one stuck read per dead mount.
const probes: CoalescedProbes<CliFsReadResult | undefined> = new Map()
const readWithinDeadline = (
  key: string,
  read: () => Promise<CliFsReadResult>
): Promise<CliFsReadResult | undefined> =>
  runProbeWithinDeadline(probes, key, read, READ_DEADLINE_MS, undefined)

export type PathFolderGuard = SilentFolderGuard & {
  /** Whether a folder's filesystem answers; a missing or unreadable folder is an answer too. */
  answers(folder: string): Promise<boolean>
}

/** For one scan or refresh pass, which asks each folder once. */
export function createSilentFolderGuard(): PathFolderGuard {
  const asked = new Map<string, Promise<boolean>>()
  let sawSilence = false
  const readOrNoteSilence = async (
    key: string,
    read: () => Promise<CliFsReadResult>
  ): Promise<CliFsReadResult | undefined> => {
    const result = await readWithinDeadline(key, read)
    sawSilence ||= result === undefined
    return result
  }
  // From the root down, so all folders on one dead mount wait for the same stuck read.
  const ask = async (folder: string): Promise<boolean> => {
    const parent = dirname(folder)
    if (parent !== folder && !(await answers(parent))) {
      return false
    }
    const answered = await readOrNoteSilence(`folder:${folder}`, () =>
      stat(folder).then(
        () => true,
        () => true
      )
    )
    return answered === true
  }
  const answers = (folder: string): Promise<boolean> => {
    const answer = asked.get(folder) ?? ask(folder)
    asked.set(folder, answer)
    return answer
  }
  return {
    answers,
    async read(folder, key, read) {
      if (!(await answers(folder))) {
        return null
      }
      const result = await readOrNoteSilence(key, read)
      if (result === undefined) {
        // The mount may have died since it answered: ask again rather than wait on its every file.
        asked.delete(folder)
        return null
      }
      return result
    },
    get sawSilence() {
      return sawSilence
    }
  }
}
