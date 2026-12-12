import type { Dirent } from 'node:fs'
import {
  isWslHookRelayConnectionId,
  WSL_HOOK_RELAY_CONNECTION_PREFIX
} from '../../../shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import {
  encodeSubagentTranscriptSessionId,
  isSafeSubagentFileStem,
  normalizeSubagentTranscriptPath
} from '../../../shared/agent-session/subagents/pi-family-subagent-transcript'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { parseJsonObject } from '../../ai-vault/parsing/session-json-object'
import type { ResolveSessionFileOptions } from '../session-file-resolver'
import {
  nativeChatTranscriptPathOnExecutionHost,
  parseSshTranscriptPath
} from '../transcript-filesystem/ssh-transcript-path'
import { readTranscriptSlice } from '../transcript-filesystem/wsl-transcript-fs-access'
import {
  wslTranscriptFsRefusal,
  type WslTranscriptFsError
} from '../transcript-filesystem/wsl-transcript-fs-error'
import {
  needsWslHostResolution,
  toHostReadableTranscriptPath
} from './host-readable-transcript-path'
import {
  consumeSubagentProbe,
  createSubagentStemScope,
  existingContainedChildFile,
  joinUnderStem,
  probeSubagentTranscriptFs,
  readContainedSubagentDir,
  type SubagentFsProbeBudget,
  type SubagentStemScope
} from './subagent-stem-containment'

const RUN_DIR_PATTERN = /^run-(\d+)$/
const MAX_SCANNED_AGENT_DIRS = 64
const MAX_PI_FS_PROBES = 128
const SESSION_HEADER_READ_BYTES = 64 * 1024

function throwIfUnavailable(unavailable: WslTranscriptFsError | undefined): null {
  if (unavailable) {
    throw unavailable
  }
  return null
}

export async function resolvePiFamilySubagentSessionFile(
  transcriptAgent: 'omp' | 'pi',
  subagent: { parentSessionId: string; subagentId: string },
  options: ResolveSessionFileOptions,
  resolveParentFile: (parentSessionId: string, wslTier: boolean) => Promise<string | null>,
  signal?: AbortSignal
): Promise<string | null> {
  signal?.throwIfAborted()
  if (!isSafeSubagentFileStem(subagent.subagentId)) {
    return null
  }
  let unavailable: WslTranscriptFsError | undefined
  const onRefusal = (error: unknown): null => {
    signal?.throwIfAborted()
    unavailable = wslTranscriptFsRefusal(error)
    return null
  }
  const hookPath = options.transcriptPath?.trim()
  const sshHook = hookPath ? parseSshTranscriptPath(hookPath) : null
  if (sshHook && hookPath) {
    return normalizeSubagentTranscriptPath(sshHook.remotePath) ? hookPath : null
  }
  const attestedWslDistro = options.wslDistro?.trim()
  if (!attestedWslDistro) {
    const executionHostPath = nativeChatTranscriptPathOnExecutionHost(
      agentHookServer.getProviderSessionSourceRowsForSessionId(subagent.parentSessionId),
      encodeSubagentTranscriptSessionId(subagent.parentSessionId, subagent.subagentId),
      hookPath
    )
    if (executionHostPath && parseSshTranscriptPath(executionHostPath)) {
      return executionHostPath
    }
  }
  const jsonlHookPath = normalizeSubagentTranscriptPath(hookPath)
  if (jsonlHookPath) {
    const direct = await toHostReadableTranscriptPath(jsonlHookPath, {
      signal,
      wslDistro: attestedWslDistro
    }).catch(onRefusal)
    if (direct) {
      return direct
    }
    if (unavailable) {
      throw unavailable
    }
  }
  if (hookPath && needsWslHostResolution(hookPath) && !attestedWslDistro) {
    return throwIfUnavailable(unavailable)
  }
  const parentFilePath = await resolveParentTranscriptFile(
    subagent.parentSessionId,
    options,
    !jsonlHookPath && !options.hostOnly,
    resolveParentFile,
    onRefusal,
    signal
  ).catch(onRefusal)
  const scope = parentFilePath ? createSubagentStemScope(parentFilePath) : null
  if (!scope) {
    return throwIfUnavailable(unavailable)
  }
  const resolved =
    transcriptAgent === 'omp'
      ? await existingContainedChildFile(
          scope,
          scope.stemDir,
          `${subagent.subagentId}.jsonl`,
          signal
        )
      : await resolvePiSubagentInStemDir(scope, subagent.subagentId, signal)
  return resolved ?? throwIfUnavailable(unavailable)
}

async function resolveParentTranscriptFile(
  parentSessionId: string,
  options: ResolveSessionFileOptions,
  wslTier: boolean,
  resolveParentFile: (parentSessionId: string, wslTier: boolean) => Promise<string | null>,
  onRefusal: (error: unknown) => null,
  signal?: AbortSignal
): Promise<string | null> {
  const attested = options.wslDistro?.trim()
  for (const row of agentHookServer.getProviderSessionSourceRowsForSessionId(parentSessionId)) {
    const rawPath = row.providerSession?.transcriptPath?.trim()
    if (
      row.providerSession?.id !== parentSessionId ||
      !rawPath ||
      (row.connectionId && (options.hostOnly || !isWslHookRelayConnectionId(row.connectionId)))
    ) {
      continue
    }
    const relay = row.connectionId?.slice(WSL_HOOK_RELAY_CONNECTION_PREFIX.length) || undefined
    if (attested && relay?.toLowerCase() !== attested.toLowerCase()) {
      continue
    }
    const hostPath = await toHostReadableTranscriptPath(rawPath, {
      signal,
      wslDistro: attested || relay
    }).catch(onRefusal)
    if (hostPath) {
      return hostPath
    }
  }
  return attested ? null : resolveParentFile(parentSessionId, wslTier)
}

async function resolvePiSubagentInStemDir(
  scope: SubagentStemScope,
  subagentId: string,
  signal?: AbortSignal
): Promise<string | null> {
  const budget: SubagentFsProbeBudget = {
    remainingProbes: MAX_PI_FS_PROBES,
    remainingDirs: MAX_SCANNED_AGENT_DIRS
  }
  const directDir = joinUnderStem(scope.stemDir, subagentId)
  const directEntries = await readContainedSubagentDir(scope, directDir, signal, budget)
  const directHit = directEntries
    ? ((await findNewestRunTranscript(scope, directDir, directEntries, budget, signal)) ??
      (await existingContainedChildFile(scope, directDir, 'session.jsonl', signal, budget)))
    : null
  if (directHit) {
    return directHit
  }
  const flatJsonl = await existingContainedChildFile(
    scope,
    scope.stemDir,
    `${subagentId}.jsonl`,
    signal,
    budget
  )
  if (flatJsonl) {
    return flatJsonl
  }

  const stemEntries = await readContainedSubagentDir(scope, scope.stemDir, signal, budget)
  for (const entry of stemEntries ?? []) {
    if (budget.remainingDirs <= 0 || budget.remainingProbes <= 0) {
      break
    }
    if (!entry.isDirectory() || entry.name === subagentId || !isSafeSubagentFileStem(entry.name)) {
      continue
    }
    budget.remainingDirs -= 1
    const agentDir = joinUnderStem(scope.stemDir, entry.name)
    const agentEntries = await readContainedSubagentDir(scope, agentDir, signal, budget)
    for (const runDirName of sortedRunDirectories(agentEntries ?? [])) {
      if (budget.remainingProbes <= 0) {
        break
      }
      const candidate = await existingContainedChildFile(
        scope,
        joinUnderStem(agentDir, runDirName),
        'session.jsonl',
        signal,
        budget
      )
      if (candidate && (await readPiSessionHeaderId(candidate, budget, signal)) === subagentId) {
        return candidate
      }
    }
  }
  return null
}

async function findNewestRunTranscript(
  scope: SubagentStemScope,
  parentDir: string,
  entries: readonly Dirent[],
  budget: SubagentFsProbeBudget,
  signal?: AbortSignal
): Promise<string | null> {
  for (const runDirName of sortedRunDirectories(entries)) {
    if (budget.remainingProbes <= 0) {
      break
    }
    const runDir = joinUnderStem(parentDir, runDirName)
    const sessionFile = await existingContainedChildFile(
      scope,
      runDir,
      'session.jsonl',
      signal,
      budget
    )
    if (sessionFile) {
      return sessionFile
    }
    const jsonlNames = ((await readContainedSubagentDir(scope, runDir, signal, budget)) ?? [])
      .flatMap((e) =>
        e.isFile() && isSafeSubagentFileStem(e.name) && e.name.toLowerCase().endsWith('.jsonl')
          ? [e.name]
          : []
      )
      .sort((left, right) => right.localeCompare(left))
    for (const fileName of jsonlNames) {
      if (budget.remainingProbes <= 0) {
        break
      }
      const candidate = await existingContainedChildFile(scope, runDir, fileName, signal, budget)
      if (candidate) {
        return candidate
      }
    }
  }
  return null
}

function sortedRunDirectories(entries: readonly Dirent[]): string[] {
  return entries
    .flatMap((entry) => {
      const match =
        entry.isDirectory() && isSafeSubagentFileStem(entry.name)
          ? RUN_DIR_PATTERN.exec(entry.name)
          : null
      const runNumber = match ? Number(match[1]) : Number.NaN
      return Number.isSafeInteger(runNumber) ? [{ name: entry.name, runNumber }] : []
    })
    .sort((left, right) => right.runNumber - left.runNumber)
    .map((run) => run.name)
}

async function readPiSessionHeaderId(
  filePath: string,
  budget: SubagentFsProbeBudget,
  signal?: AbortSignal
): Promise<string | null> {
  if (!consumeSubagentProbe(budget)) {
    return null
  }
  const head = await probeSubagentTranscriptFs(
    () => readTranscriptSlice(filePath, 0, SESSION_HEADER_READ_BYTES, 'exact', signal),
    signal
  )
  const text = head?.toString('utf8') ?? ''
  const newlineIndex = text.indexOf('\n')
  if (newlineIndex === -1) {
    return null
  }
  const rawLine = text.slice(0, newlineIndex)
  const record = parseJsonObject(rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine)
  return record?.type === 'session' && typeof record.id === 'string' && record.id.length > 0
    ? record.id
    : null
}
