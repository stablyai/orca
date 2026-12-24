import { win32 } from 'node:path'
import {
  normalizeWindowsDirKey,
  probeCandidateAsync,
  searchWindowsPathDirectories,
  settledStallCount,
  waitForStalledProbe
} from './windows-path-probe-async'

// Match libuv uv__search_path: only native .com/.exe binaries (never .bat/.cmd, which Node rejects without a shell).
const LIBUV_WINDOWS_EXTENSIONS = ['.com', '.exe'] as const
// cmd.exe runs these and also searches cwd first, so an explicit bare shim name resolves by its exact name.
const CMD_SHIM_EXTENSIONS = ['.cmd', '.bat'] as const

/** Measured from the stall, so a drive that stays hung delays only the lookups made soon after it hung. */
export const STALLED_PROBE_WAIT_MS = 10_000

export type WindowsPathExecutableAsyncResult = {
  resolved: string | null
  timedOut: boolean
}

export function candidateNames(program: string): string[] {
  const lower = program.toLowerCase()
  if ([...LIBUV_WINDOWS_EXTENSIONS, ...CMD_SHIM_EXTENSIONS].some((ext) => lower.endsWith(ext))) {
    return [program]
  }
  return LIBUV_WINDOWS_EXTENSIONS.map((ext) => `${program}${ext}`)
}

async function probeWindowsPathAsync(
  program: string,
  pathValue: string,
  env: NodeJS.ProcessEnv,
  isFile: (filePath: string) => Promise<boolean>,
  probeTimeoutMs: number,
  answers: ReadonlyMap<string, boolean>
): Promise<WindowsPathExecutableAsyncResult> {
  const names = candidateNames(program)
  let timedOut = false
  for (const dir of searchWindowsPathDirectories(pathValue, env)) {
    const dirKey = normalizeWindowsDirKey(dir)
    for (const name of names) {
      const candidate = win32.join(dir, name)
      const answer = answers.get(candidate)
      const outcome =
        answer === undefined
          ? await probeCandidateAsync(candidate, dirKey, isFile, probeTimeoutMs)
          : answer
            ? 'found'
            : 'missing'
      if (outcome === 'found') {
        return { resolved: candidate, timedOut }
      }
      if (outcome === 'timeout') {
        timedOut = true
        break
      }
    }
  }
  return { resolved: null, timedOut }
}

/** A tool hidden by a stalled directory is unknown, not absent: search again as stalled probes answer. */
export async function probeWindowsPathThroughStalls(
  program: string,
  pathValue: string,
  env: NodeJS.ProcessEnv,
  isFile: (filePath: string) => Promise<boolean>,
  probeTimeoutMs: number,
  stalledWaitMs: number
): Promise<WindowsPathExecutableAsyncResult> {
  // Keeps answers that arrive after their timeout, so a slow drive makes progress on every pass.
  const answers = new Map<string, boolean>()
  const recordAnswer = async (filePath: string): Promise<boolean> => {
    const exists = await isFile(filePath)
    answers.set(filePath, exists)
    return exists
  }
  let stopAt: number | undefined
  while (true) {
    const settledBefore = settledStallCount()
    const result = await probeWindowsPathAsync(
      program,
      pathValue,
      env,
      recordAnswer,
      probeTimeoutMs,
      answers
    )
    if (result.resolved !== null || !result.timedOut) {
      return result
    }
    stopAt ??= performance.now() + stalledWaitMs
    if (!(await waitForStalledProbe(settledBefore, stalledWaitMs, stopAt))) {
      return result
    }
  }
}
