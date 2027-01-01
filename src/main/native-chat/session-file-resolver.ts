import { claudeProfileHistoryDirs } from '../claude-accounts/profiles/routing/claude-profile-installed-router'
import { join } from 'node:path'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import {
  resolveNativeChatTranscriptAgent,
  type NativeChatTranscriptAgent
} from '#shared/native-chat/native-chat-agent-support'
import { resolveMuseSessionsDir } from '#shared/agent-hook-listener/providers/muse/muse-session-log'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import {
  claudeProjectsHostDirs,
  codexHomeSessionsDir,
  copilotSessionsHostDirs,
  ompSessionsRootDirs,
  uniqueDirs
} from '../ai-vault/discovery/session-scanner-roots'
import { archivedCodexRolloutPath } from '../codex/history/resume/codex-rollout-layout'
import { resolveOrcaManagedCodexHomePath } from '../codex/configuration/homes/codex-home-paths'
import { resolveGrokSessionTiers } from './transcript-discovery/session-file-resolver-grok-tiers'
import {
  isAcceptedHookTranscriptPath,
  resolveCodexSessionTiers,
  resolveHookTranscriptPath
} from './transcript-discovery/codex-transcript-path-resolution'
import {
  hostAdditionalCodexHomePaths,
  needsWslHostResolution,
  toHostReadableTranscriptPath,
  wslAgentSessionsDirs
} from './transcript-discovery/host-readable-transcript-path'
import type { SessionIdLookupAgent } from './transcript-discovery/session-file-id-layouts'
import { findWslSessionPath } from './transcript-discovery/wsl-session-path-scan'
import { findClaudeCwdSessionFile } from './transcript-discovery/session-file-resolver-claude-probe'
import {
  findHostSessionFile,
  indexedCodexContinuation,
  type HostSessionLookupOptions
} from './transcript-discovery/session-file-host-lookup'
import { parseSshTranscriptPath } from './transcript-filesystem/ssh-transcript-path'
import { wslTranscriptFsRefusal } from './transcript-filesystem/wsl-transcript-fs-error'
import type { WslTranscriptFsError } from './transcript-filesystem/wsl-transcript-fs-error'

// Read shared discovery roots per call; preference order prevents cross-account matches.
function claudeProjectsDirs(): string[] {
  return uniqueDirs([...claudeProjectsHostDirs(), ...claudeProfileHistoryDirs('projects')])
}

// Search managed Codex before user homes; use the path-only getter to avoid launch-time mkdirSync on polls.
function codexSessionsDirs(): string[] {
  return uniqueDirs([join(resolveOrcaManagedCodexHomePath(), 'sessions'), codexHomeSessionsDir()])
}

// Enumerate account homes only after common roots miss to avoid unnecessary disk work.
function codexAccountSessionsDirs(): string[] {
  try {
    return hostAdditionalCodexHomePaths().map((home) => join(home, 'sessions'))
  } catch (error) {
    // Account enumeration failure must still allow the WSL tier.
    console.warn('[session-file-resolver] could not list Codex account homes:', error)
    return []
  }
}

/** Every host Codex home the default lookup searches, without its WSL tier. */
export function hostCodexSessionsDirs(): string[] {
  return uniqueDirs([...codexSessionsDirs(), ...codexAccountSessionsDirs()])
}

export type ResolveSessionFileOptions = {
  strictErrors?: boolean
  assertCurrent?: () => void
  claudeProjectsDir?: string
  /** Claude and Grok: probe this cwd's project bucket or session group first in each host root. */
  cwd?: string
  /** Claude only: probe just the cwd's own buckets, as given and resolved, never every bucket. */
  cwdBucketOnly?: boolean
  /** Defaults to managed Codex then CODEX_HOME/~/.codex, in order. */
  codexSessionsDirs?: string[]
  onCodexStore?: (root: string) => void
  /** Codex only: a host store's `.jsonl.zst` counts when it holds no plain rollout. */
  includeCompressedCodex?: boolean
  /** Opt-in for chat readers that echo `transcriptSource`; everyone else keeps the original file. */
  followCodexContinuation?: boolean
  copilotSessionsDir?: string
  grokSessionsDir?: string
  ompSessionsDir?: string
  museSessionsDir?: string
  /** Hook paths are authoritative: Claude filenames may differ from its reported session ID. */
  transcriptPath?: string
  /** Restrict exact-path resolution to this attested guest. */
  wslDistro?: string
  /** Search only this machine's stores, never running WSL distros. */
  hostOnly?: boolean
}

/** Prefer hook paths, then provider-specific ID lookup; null means no matching transcript. */
export async function resolveSessionFilePath(
  agent: AgentType,
  sessionId: string,
  options: ResolveSessionFileOptions = {},
  signal?: AbortSignal
): Promise<string | null> {
  signal?.throwIfAborted()
  const transcriptAgent = resolveNativeChatTranscriptAgent(agent)
  if (!transcriptAgent || transcriptAgent === 'opencode') {
    return null
  }
  let unavailable: WslTranscriptFsError | undefined
  const hookPath = options.transcriptPath?.trim()
  const allowCompressedCodex =
    transcriptAgent === 'codex' && options.includeCompressedCodex === true
  const jsonlHookPath =
    hookPath && isAcceptedHookTranscriptPath(hookPath, allowCompressedCodex) ? hookPath : undefined
  // SSH paths are readable only on their attested host; never fall back to this machine.
  if (hookPath && parseSshTranscriptPath(hookPath)) {
    return jsonlHookPath ?? null
  }
  if (jsonlHookPath) {
    try {
      const hostReadable = await resolveHookTranscriptPath(
        jsonlHookPath,
        allowCompressedCodex,
        (candidate) =>
          toHostReadableTranscriptPath(candidate, { signal, wslDistro: options.wslDistro }),
        signal
      )
      if (hostReadable) {
        return hostReadable
      }
    } catch (error) {
      signal?.throwIfAborted()
      // Preserve incomplete-probe refusal unless ID lookup finds a valid hit.
      unavailable = wslTranscriptFsRefusal(error)
    }
  }

  // Guest hook paths remain authoritative without attestation; never cross to host/other-distro ID matches.
  if (hookPath && needsWslHostResolution(hookPath)) {
    if (unavailable) {
      throw unavailable
    }
    return null
  }

  // Attested WSL sessions cannot fall back to host or other-distro ID matches.
  if (options.wslDistro?.trim()) {
    if (unavailable) {
      throw unavailable
    }
    return null
  }

  // Host hook paths prove a host-launched agent, so its transcript cannot be in a guest.
  const wslTier = !jsonlHookPath && !options.hostOnly
  const resolved = await resolveSessionFileById(
    transcriptAgent,
    sessionId,
    options,
    wslTier,
    signal
  )
  // A live copy anywhere outranks the one Codex moved to its archive.
  const archivedPath =
    !resolved && transcriptAgent === 'codex' && jsonlHookPath
      ? archivedCodexRolloutPath(jsonlHookPath)
      : null
  const archived =
    archivedPath &&
    (await resolveHookTranscriptPath(
      archivedPath,
      allowCompressedCodex,
      (candidate) => toHostReadableTranscriptPath(candidate, { signal }),
      signal
    ))
  if (archived) {
    return archived
  }
  if (!resolved && unavailable) {
    throw unavailable
  }
  return resolved
}

async function resolveSessionFileById(
  transcriptAgent: NativeChatTranscriptAgent,
  sessionId: string,
  options: ResolveSessionFileOptions,
  wslTier: boolean,
  signal?: AbortSignal
): Promise<string | null> {
  if (transcriptAgent === 'opencode') {
    return null
  }
  const trimmedId = sessionId.trim()
  if (!trimmedId) {
    return null
  }

  // Explicit roots pin an account; fallback could silently read another account’s transcript.
  if (transcriptAgent === 'claude') {
    const override = options.claudeProjectsDir
    return resolveTiered('claude', trimmedId, override ? [override] : claudeProjectsDirs(), {
      wslTier: wslTier && !override,
      cwd: options.cwd,
      cwdBucketOnly: options.cwdBucketOnly,
      signal,
      assertCurrent: options.assertCurrent,
      strictErrors: options.strictErrors
    })
  }
  if (transcriptAgent === 'codex') {
    const override = options.codexSessionsDirs
    return resolveCodexSessionTiers({
      primaryDirs: override ?? codexSessionsDirs(),
      override,
      includeCompressed: options.includeCompressedCodex,
      wslTier,
      accountDirs: codexAccountSessionsDirs,
      findInDirs: (dirs, lookupOptions, resolveHit) =>
        findFirstInDirs('codex', trimmedId, dirs, lookupOptions, resolveHit),
      lookupBase: {
        followCodexContinuation: options.followCodexContinuation,
        onCodexStore: options.onCodexStore,
        signal,
        assertCurrent: options.assertCurrent,
        strictErrors: options.strictErrors
      }
    })
  }
  if (transcriptAgent === 'copilot') {
    const override = options.copilotSessionsDir
    return resolveTiered('copilot', trimmedId, override ? [override] : copilotSessionsHostDirs(), {
      wslTier: wslTier && !override,
      signal,
      strictErrors: options.strictErrors
    })
  }
  if (transcriptAgent === 'grok') {
    const lookupOptions = { cwd: options.cwd, signal, strictErrors: options.strictErrors }
    return resolveGrokSessionTiers(
      (agent, hostDirs, includeWsl) =>
        resolveTiered(agent, trimmedId, hostDirs, { ...lookupOptions, wslTier: includeWsl }),
      options.grokSessionsDir,
      wslTier
    )
  }
  if (transcriptAgent === 'omp') {
    const override = options.ompSessionsDir
    return resolveTiered('omp', trimmedId, ompSessionsRootDirs({ ompSessionsDir: override }), {
      wslTier: wslTier && override === undefined,
      signal,
      strictErrors: options.strictErrors
    })
  }
  if (transcriptAgent === 'muse') {
    return resolveTiered('muse', trimmedId, [resolveMuseSessionsDir(options.museSessionsDir)], {
      wslTier: false,
      signal,
      strictErrors: options.strictErrors
    })
  }
  transcriptAgent satisfies never
  return null
}

/** Search preferred host roots, account roots, then running WSL distros. */
async function resolveTiered(
  agent: SessionIdLookupAgent,
  sessionId: string,
  hostDirs: readonly string[],
  options: HostSessionLookupOptions & {
    wslTier: boolean
    accountDirs?: () => readonly string[]
  }
): Promise<string | null> {
  const { signal } = options
  const hit = await findFirstInDirs(agent, sessionId, hostDirs, options)
  if (hit) {
    return hit
  }
  const accountDirs = (options.accountDirs?.() ?? []).filter((dir) => !hostDirs.includes(dir))
  const accountHit = await findFirstInDirs(agent, sessionId, accountDirs, options)
  // Muse has no WSL tier: its root follows XDG_DATA_HOME.
  if (accountHit || !options.wslTier || agent === 'muse') {
    return accountHit
  }
  signal?.throwIfAborted()
  // Defer WSL process/filesystem discovery until host roots miss.
  const wslDirs = (await wslAgentSessionsDirs(agent)).filter((dir) => !hostDirs.includes(dir))
  signal?.throwIfAborted()
  return findFirstInDirs(agent, sessionId, wslDirs, options)
}

async function findWslDirSessionFile(
  agent: SessionIdLookupAgent,
  dir: string,
  sessionId: string,
  options: HostSessionLookupOptions
): Promise<string | null> {
  if (agent === 'claude') {
    const cwdHit = await findClaudeCwdSessionFile(dir, sessionId, options)
    if (cwdHit || options.cwdBucketOnly) {
      return cwdHit
    }
  }
  return findWslSessionPath(agent, dir, sessionId, options.signal, options.includeCompressed)
}

// Each root finishes (cwd bucket, then every bucket) before the next, so account order still wins.
async function findFirstInDirs(
  agent: SessionIdLookupAgent,
  sessionId: string,
  dirs: readonly string[],
  options: HostSessionLookupOptions,
  resolveHit?: (hit: string, dir: string) => Promise<string | null>
): Promise<string | null> {
  const { signal, strictErrors, followCodexContinuation, includeCompressed } = options
  let unavailable: WslTranscriptFsError | undefined
  for (const dir of dirs) {
    try {
      const wsl = isWslUncPath(dir)
      if (!wsl && agent === 'codex' && followCodexContinuation && !includeCompressed) {
        const indexed = await indexedCodexContinuation(dir, sessionId, signal)
        signal?.throwIfAborted()
        options.assertCurrent?.()
        // A newer compressed twin can disqualify the segment, not the rest of this home.
        if (indexed && (!resolveHit || (await resolveHit(indexed, dir)))) {
          options.onCodexStore?.(dir)
          return indexed
        }
      }
      const hit = wsl
        ? await findWslDirSessionFile(agent, dir, sessionId, options)
        : await findHostSessionFile(agent, dir, sessionId, options)
      if (hit) {
        const resolved = resolveHit ? await resolveHit(hit, dir) : hit
        if (resolved) {
          if (!wsl && agent === 'codex') {
            options.onCodexStore?.(dir)
          }
          return resolved
        }
      }
    } catch (error) {
      signal?.throwIfAborted()
      if (strictErrors) {
        throw error
      }
      unavailable = wslTranscriptFsRefusal(error)
    }
  }
  // An incomplete scan cannot prove absence.
  if (unavailable) {
    throw unavailable
  }
  return null
}
