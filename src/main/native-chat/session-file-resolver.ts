import { claudeProfileHistoryDirs } from '../claude-accounts/profiles/routing/claude-profile-installed-router'
import { readdir } from 'node:fs/promises'
import { extname, join } from 'node:path'
import type { AgentType } from '../../shared/agent-status/contracts/agent-status-types'
import {
  resolveNativeChatTranscriptAgent,
  type NativeChatTranscriptAgent
} from '../../shared/native-chat/native-chat-agent-support'
import { isWslUncPath } from '../../shared/file-access/wsl-paths'
import { forEachSessionFile } from '../ai-vault/discovery/session-scanner-discovery'
import {
  claudeProjectsHostDirs,
  codexHomeSessionsDir,
  ompSessionsRootDirs,
  uniqueDirs
} from '../ai-vault/discovery/session-scanner-roots'
import { resolveOrcaManagedCodexHomePath } from '../codex/configuration/homes/codex-home-paths'
import {
  COMPRESSED_ROLLOUT_SUFFIX,
  preferPlainRolloutTwin,
  rolloutTwinPath
} from '../codex/history/rollouts/codex-rollout-compressed-twin'
import { findGrokChatHistoryBySessionId } from '../../shared/agent-hook-listener/providers/grok/grok-session-paths'
import { findGrokAgentHostTranscriptBySessionId } from '../../shared/agent-hook-listener/providers/grok/grok-agent-host-paths'
import { resolveGrokSessionTiers } from './transcript-discovery/session-file-resolver-grok-tiers'
import {
  hostAdditionalCodexHomePaths,
  needsWslHostResolution,
  toHostReadableTranscriptPath,
  wslAgentSessionsDirs
} from './transcript-discovery/host-readable-transcript-path'
import {
  SESSION_FILE_ID_LAYOUTS,
  type SessionIdLookupAgent
} from './transcript-discovery/session-file-id-layouts'
import { findWslSessionPath } from './transcript-discovery/wsl-session-path-scan'
import { findClaudeSessionFile } from './transcript-discovery/session-file-resolver-claude-probe'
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
  /** Claude only: probe this cwd's project bucket first in each root. */
  cwd?: string
  /** Defaults to managed Codex then CODEX_HOME/~/.codex, in order. */
  codexSessionsDirs?: string[]
  /** Codex only: a host store's `.jsonl.zst` counts when it holds no plain rollout. */
  includeCompressedCodex?: boolean
  grokSessionsDir?: string
  ompSessionsDir?: string
  /** Hook paths are authoritative: Claude filenames may differ from its reported session ID. */
  transcriptPath?: string
  /** Restrict exact-path resolution to this attested guest. */
  wslDistro?: string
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
  const jsonlHookPath = hookPath && extname(hookPath) === '.jsonl' ? hookPath : undefined
  // SSH paths are readable only on their attested host; never fall back to this machine.
  if (hookPath && parseSshTranscriptPath(hookPath)) {
    return jsonlHookPath ?? null
  }
  if (jsonlHookPath) {
    try {
      const hostReadable = await toHostReadableTranscriptPath(jsonlHookPath, {
        signal,
        wslDistro: options.wslDistro
      })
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
  const wslTier = !jsonlHookPath
  const resolved = await resolveSessionFileById(
    transcriptAgent,
    sessionId,
    options,
    wslTier,
    signal
  )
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
      signal,
      assertCurrent: options.assertCurrent,
      strictErrors: options.strictErrors
    })
  }
  if (transcriptAgent === 'codex') {
    const override = options.codexSessionsDirs
    return resolveTiered('codex', trimmedId, override ?? codexSessionsDirs(), {
      wslTier: wslTier && !override,
      ...(override ? {} : { accountDirs: codexAccountSessionsDirs }),
      signal,
      assertCurrent: options.assertCurrent,
      strictErrors: options.strictErrors,
      includeCompressed: options.includeCompressedCodex
    })
  }
  if (transcriptAgent === 'grok') {
    const lookupOptions = { signal, strictErrors: options.strictErrors }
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
  transcriptAgent satisfies never
  return null
}

/** Search preferred host roots, account roots, then running WSL distros. */
async function resolveTiered(
  agent: SessionIdLookupAgent,
  sessionId: string,
  hostDirs: readonly string[],
  options: HostLookupOptions & {
    wslTier: boolean
    accountDirs?: () => readonly string[]
    includeCompressed?: boolean
  }
): Promise<string | null> {
  const { signal } = options
  const hit = await findFirstInDirs(agent, sessionId, hostDirs, options)
  if (hit) {
    return hit
  }
  const accountDirs = (options.accountDirs?.() ?? []).filter((dir) => !hostDirs.includes(dir))
  const accountHit = await findFirstInDirs(agent, sessionId, accountDirs, options)
  if (accountHit || !options.wslTier) {
    return accountHit
  }
  signal?.throwIfAborted()
  // Defer WSL process/filesystem discovery until host roots miss.
  const wslDirs = (await wslAgentSessionsDirs(agent)).filter((dir) => !hostDirs.includes(dir))
  signal?.throwIfAborted()
  return findFirstInDirs(agent, sessionId, wslDirs, options)
}

type HostLookupOptions = Pick<
  ResolveSessionFileOptions,
  'cwd' | 'strictErrors' | 'assertCurrent'
> & { signal?: AbortSignal; includeCompressed?: boolean }

// Each root finishes (cwd bucket, then every bucket) before the next, so account order still wins.
async function findFirstInDirs(
  agent: SessionIdLookupAgent,
  sessionId: string,
  dirs: readonly string[],
  options: HostLookupOptions
): Promise<string | null> {
  const { signal, strictErrors } = options
  let unavailable: WslTranscriptFsError | undefined
  for (const dir of dirs) {
    try {
      const hit = isWslUncPath(dir)
        ? await findWslSessionPath(agent, dir, sessionId, signal)
        : await findHostSessionFile(agent, dir, sessionId, options)
      if (hit) {
        return hit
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

async function findHostSessionFile(
  agent: SessionIdLookupAgent,
  root: string,
  sessionId: string,
  options: HostLookupOptions
): Promise<string | null> {
  const { signal, strictErrors, assertCurrent } = options
  if (agent === 'grok-agent-host' || (agent === 'grok' && !strictErrors)) {
    // Bound main-thread work with direct-layout async lookup rather than a recursive scan.
    signal?.throwIfAborted()
    const findBySessionId =
      agent === 'grok' ? findGrokChatHistoryBySessionId : findGrokAgentHostTranscriptBySessionId
    const history = await findBySessionId(root, sessionId)
    signal?.throwIfAborted()
    return history
  }
  if (agent === 'claude') {
    return findClaudeSessionFile(root, sessionId, options)
  }
  const { fileMatchesId, directoryPredicate } = SESSION_FILE_ID_LAYOUTS[agent]
  const wanted = (id: string): boolean => id === sessionId
  const compressed = agent === 'codex' && options.includeCompressed === true
  // An id names one file, so the walk stops at the first match through its own abort reason.
  const found = new AbortController()
  let hit: string | null = null
  try {
    // The walk handles missing roots; synchronous existence probes would block the main thread.
    await forEachSessionFile(
      root,
      agent,
      [],
      {
        extensions: new Set(compressed ? ['.jsonl', COMPRESSED_ROLLOUT_SUFFIX] : ['.jsonl']),
        filePredicate: (path) =>
          path.endsWith(COMPRESSED_ROLLOUT_SUFFIX)
            ? path.endsWith(`.jsonl${COMPRESSED_ROLLOUT_SUFFIX}`) &&
              fileMatchesId(rolloutTwinPath(path), sessionId)
            : fileMatchesId(path, sessionId),
        directoryPredicate: directoryPredicate
          ? (name, depth) => directoryPredicate(name, depth, wanted)
          : undefined,
        signal: signal ? AbortSignal.any([signal, found.signal]) : found.signal,
        readDirectory:
          assertCurrent &&
          (async (path) => {
            assertCurrent()
            const entries = await readdir(path, { withFileTypes: true })
            assertCurrent()
            return entries
          }),
        strictErrors
      },
      (path) => {
        hit ??= path
        found.abort()
      }
    )
  } catch (error) {
    if (hit === null || signal?.aborted) {
      throw error
    }
  }
  signal?.throwIfAborted()
  return hit && preferPlainRolloutTwin(hit)
}
