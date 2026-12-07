import { dirname, isAbsolute, relative } from 'node:path'
import { isLegacySharedCodexHome } from '../../../shared/ai-vault/resume/ai-vault-resume-preparation'
import { isWslUncPath } from '../../../shared/file-access/wsl-paths'
import { uniqueDirs } from '../../ai-vault/discovery/session-scanner-roots'
import {
  preferPlainRolloutTwin,
  rolloutTwinPath
} from '../../codex/history/rollouts/codex-rollout-compressed-twin'
import { wslGatedStat } from '../transcript-filesystem/wsl-transcript-fs-access'
import { wslAgentSessionsDirs } from './host-readable-transcript-path'
import type { HostSessionLookupOptions } from './session-file-host-lookup'

export function isAcceptedHookTranscriptPath(path: string, allowCompressedCodex: boolean): boolean {
  const lower = path.toLowerCase()
  return lower.endsWith('.jsonl') || (allowCompressedCodex && lower.endsWith('.jsonl.zst'))
}

const twinStat = (isWsl: boolean, priority: 'exact' | 'scan', signal?: AbortSignal) =>
  isWsl ? (t: string) => wslGatedStat(t, priority, signal) : undefined

export async function resolveHookTranscriptPath(
  hookPath: string,
  allowCompressedCodex: boolean,
  resolveHostPath: (candidate: string) => Promise<string | null>,
  signal?: AbortSignal
): Promise<string | null> {
  const host = await resolveHostPath(hookPath)
  if (host) {
    if (!allowCompressedCodex) {
      return host
    }
    try {
      return await preferPlainRolloutTwin(host, twinStat(isWslUncPath(host), 'exact', signal))
    } catch {
      signal?.throwIfAborted()
      return host
    }
  }
  const twin = allowCompressedCodex ? rolloutTwinPath(hookPath) : hookPath
  return twin !== hookPath ? resolveHostPath(twin) : null
}

/** Returns the rollout twin when it supersedes `filePath` (`.jsonl` on restore or `.jsonl.zst` on re-compression). */
export async function preferredRolloutTwinSwitch(
  filePath: string,
  isWslPath: boolean,
  signal?: AbortSignal
): Promise<string | null> {
  const twin = rolloutTwinPath(filePath)
  if (twin === filePath) {
    return null
  }
  try {
    const stat = twinStat(isWslPath, 'exact', signal)
    return (await preferPlainRolloutTwin(filePath, stat)) === twin ? twin : null
  } catch {
    return null
  }
}

function isInsideDir(filePath: string, dir: string): boolean {
  const rel = relative(dir, filePath)
  return Boolean(rel) && !/^\.\.($|[\\/])/.test(rel) && !isAbsolute(rel)
}

/** Search plain rollouts across all Codex homes first so frozen `.zst` copies never shadow live `.jsonl` files. */
export async function resolveCodexSessionTiers(args: {
  primaryDirs: readonly string[]
  override?: readonly string[]
  includeCompressed?: boolean
  wslTier: boolean
  accountDirs: () => readonly string[]
  findInDirs: (dirs: readonly string[], opts: HostSessionLookupOptions) => Promise<string | null>
  lookupBase: HostSessionLookupOptions
}): Promise<string | null> {
  const { primaryDirs, override, includeCompressed, wslTier, findInDirs, lookupBase } = args
  const findPlain = async (dirs: readonly string[]) => {
    const hit = await findInDirs(dirs, lookupBase)
    if (
      !hit ||
      includeCompressed !== true ||
      dirs.some((d) => isLegacySharedCodexHome(dirname(d)) && isInsideDir(hit, d))
    ) {
      return hit
    }
    return preferPlainRolloutTwin(hit, twinStat(isWslUncPath(hit), 'scan', lookupBase.signal))
  }
  const plainPrimary = await findPlain(primaryDirs)
  if (plainPrimary) {
    return plainPrimary
  }
  const extraAccount = override ? [] : args.accountDirs().filter((d) => !primaryDirs.includes(d))
  const plainAccount = await findPlain(extraAccount)
  if (plainAccount) {
    return plainAccount
  }
  if (includeCompressed === true) {
    // Legacy shared home holds frozen `.zst` copies of rollouts owned by other homes.
    const dirs = uniqueDirs([...primaryDirs, ...extraAccount]).filter(
      (dir) => !isLegacySharedCodexHome(dirname(dir))
    )
    const compressedHit = await findInDirs(dirs, { ...lookupBase, includeCompressed: true })
    if (compressedHit) {
      return compressedHit
    }
  }
  if (!wslTier || override) {
    return null
  }
  lookupBase.signal?.throwIfAborted()
  const wslDirs = (await wslAgentSessionsDirs('codex')).filter((d) => !primaryDirs.includes(d))
  lookupBase.signal?.throwIfAborted()
  return (
    (await findPlain(wslDirs)) ??
    (includeCompressed === true
      ? await findInDirs(wslDirs, { ...lookupBase, includeCompressed: true })
      : null)
  )
}
