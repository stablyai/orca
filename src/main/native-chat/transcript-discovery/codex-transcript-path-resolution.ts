import { dirname } from 'node:path'
import { isLegacySharedCodexHome } from '../../../shared/ai-vault/resume/ai-vault-resume-preparation'
import { isWslUncPath } from '../../../shared/file-access/wsl-paths'
import { uniqueDirs } from '../../ai-vault/discovery/session-scanner-roots'
import {
  preferPlainRolloutTwin,
  rolloutTwinPath
} from '../../codex/history/rollouts/codex-rollout-compressed-twin'
import { wslGatedStat } from '../transcript-filesystem/wsl-transcript-fs-access'
import {
  wslTranscriptFsRefusal,
  type WslTranscriptFsError
} from '../transcript-filesystem/wsl-transcript-fs-error'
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
  if (!host) {
    const twin = allowCompressedCodex ? rolloutTwinPath(hookPath) : hookPath
    return twin !== hookPath ? resolveHostPath(twin) : null
  }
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

/** Returns the rollout twin when it supersedes `filePath` (`.jsonl` on restore or `.jsonl.zst` on re-compression). */
export async function preferredRolloutTwinSwitch(
  filePath: string,
  isWslPath: boolean,
  signal?: AbortSignal
): Promise<string | null> {
  const twin = rolloutTwinPath(filePath)
  try {
    const stat = twinStat(isWslPath, 'exact', signal)
    return twin !== filePath && (await preferPlainRolloutTwin(filePath, stat)) === twin
      ? twin
      : null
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
  findInDirs: (
    dirs: readonly string[],
    opts: HostSessionLookupOptions,
    resolveHit?: (hit: string, dir: string) => Promise<string>
  ) => Promise<string | null>
  lookupBase: HostSessionLookupOptions
}): Promise<string | null> {
  const { primaryDirs, override, includeCompressed, wslTier, findInDirs, lookupBase } = args
  const resolvePlainHit =
    includeCompressed === true
      ? (hit: string, dir: string) =>
          isLegacySharedCodexHome(dirname(dir))
            ? Promise.resolve(hit)
            : preferPlainRolloutTwin(hit, twinStat(isWslUncPath(hit), 'scan', lookupBase.signal))
      : undefined
  const findPlain = (dirs: readonly string[]) => findInDirs(dirs, lookupBase, resolvePlainHit)
  const findCompressed = (dirs: readonly string[]) =>
    findInDirs(dirs, { ...lookupBase, includeCompressed: true })
  const plainPrimary = await findPlain(primaryDirs)
  if (plainPrimary) {
    return plainPrimary
  }
  const extraAccount = override ? [] : args.accountDirs().filter((d) => !primaryDirs.includes(d))
  // Legacy shared home holds frozen `.zst` copies of rollouts owned by other homes.
  const hostHit =
    (await findPlain(extraAccount)) ??
    (includeCompressed === true
      ? await findCompressed(
          uniqueDirs([...primaryDirs, ...extraAccount]).filter(
            (dir) => !isLegacySharedCodexHome(dirname(dir))
          )
        )
      : null)
  if (hostHit || !wslTier || override) {
    return hostHit
  }
  lookupBase.signal?.throwIfAborted()
  const wslDirs = (await wslAgentSessionsDirs('codex')).filter((d) => !primaryDirs.includes(d))
  lookupBase.signal?.throwIfAborted()
  let wslUnavailable: WslTranscriptFsError | undefined
  const wslPlain = await findPlain(wslDirs).catch((error: unknown) => {
    lookupBase.signal?.throwIfAborted()
    if (lookupBase.strictErrors) {
      throw error
    }
    wslUnavailable = wslTranscriptFsRefusal(error)
    return null
  })
  const wslHit = wslPlain ?? (includeCompressed === true ? await findCompressed(wslDirs) : null)
  if (!wslHit && wslUnavailable) {
    throw wslUnavailable
  }
  return wslHit
}
