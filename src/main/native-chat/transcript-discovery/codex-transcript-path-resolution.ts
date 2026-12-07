import { dirname } from 'node:path'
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

export async function resolveHookTranscriptPath(
  hookPath: string,
  allowCompressedCodex: boolean,
  resolveHostPath: (candidate: string) => Promise<string | null>,
  signal?: AbortSignal
): Promise<string | null> {
  const hostReadable = await resolveHostPath(hookPath)
  if (hostReadable) {
    const stat = isWslUncPath(hostReadable)
      ? (t: string) => wslGatedStat(t, 'exact', signal)
      : undefined
    return allowCompressedCodex ? preferPlainRolloutTwin(hostReadable, stat) : hostReadable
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
    const stat = isWslPath ? (t: string) => wslGatedStat(t, 'exact', signal) : undefined
    return (await preferPlainRolloutTwin(filePath, stat)) === twin ? twin : null
  } catch {
    return null
  }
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
  const plainPrimary = await findInDirs(primaryDirs, lookupBase)
  if (plainPrimary) {
    return plainPrimary
  }
  const extraAccount = override ? [] : args.accountDirs().filter((d) => !primaryDirs.includes(d))
  const plainAccount = await findInDirs(extraAccount, lookupBase)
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
    (await findInDirs(wslDirs, lookupBase)) ??
    (includeCompressed === true
      ? await findInDirs(wslDirs, { ...lookupBase, includeCompressed: true })
      : null)
  )
}
