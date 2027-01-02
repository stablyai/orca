// The files a group post names, for a member on another computer: each is copied into that member's
// chat there, and the question names the copy, since a path on this computer opens nothing there.
import { readFile, stat } from 'node:fs/promises'
import { AGENT_SESSION_ATTACHMENT_MAX_BYTES } from '#shared/agent-session/agent-session-attachments'
import { isWindowsAbsolutePathLike } from '#shared/file-access/cross-platform-path'
import { isModuleAliasReference } from '#shared/native-chat/input/composer/module-alias-reference'
import {
  uploadBufferWith,
  type AgentSessionAttachmentCall
} from '../../native-chat/agent-session-attachments/agent-session-attachment-upload-client'
import type { OrchestrationWorkerServer } from '../../runtime/orchestration/federation/environment-transport'
import type { RuntimeOrchestrationPart } from '../../runtime/orchestration/runtime-orchestration-part'

const CALL_TIMEOUT_MS = 30_000
const FILE_REFERENCE = /@"((?:\\"|[^"])*)"|@'([^']*)'|@((?:[\\/]|[A-Za-z]:[\\/])\S*)/g
// Starts only where a run does, so a long run that isn't trailing is read once.
const TRAILING_PUNCTUATION =
  /(?<![.,;:!?\uFF0C\u3002\u3001\uFF1B\uFF1A\uFF01\uFF1F])[.,;:!?\uFF0C\u3002\u3001\uFF1B\uFF1A\uFF01\uFF1F]+$/u

export function remoteFileName(path: string): string {
  const separator = isWindowsAbsolutePathLike(path) ? /[\\/]/ : /\//
  return path.split(separator).findLast(Boolean) ?? path
}

/** `after`: punctuation an unquoted path ends with, which is the sentence's unless such a file exists. */
export type FileReference = { path: string; after: string }

/** `text` in order: its words, and each `@path` reference to a file by its full path. */
export function splitFileReferences(text: string): (string | FileReference)[] {
  const parts: (string | FileReference)[] = []
  let last = 0
  for (const match of text.matchAll(FILE_REFERENCE)) {
    const bare = match[3]?.replace(TRAILING_PUNCTUATION, '')
    const path = bare ?? match[1]?.replaceAll('\\"', '"') ?? match[2] ?? ''
    const isAbsolute = path.startsWith('/') || isWindowsAbsolutePathLike(path)
    if (!isAbsolute || (bare !== undefined && isModuleAliasReference(`@${bare}`))) {
      continue
    }
    parts.push(text.slice(last, match.index), { path, after: match[3]?.slice(path.length) ?? '' })
    last = match.index + match[0].length
  }
  return [...parts, text.slice(last)].filter((part) => part !== '')
}

/** The path there of each file that exists here, by its path here; null for one that wasn't copied. */
export type RemoteFileCopies = ReadonlyMap<string, string | null>

/** Copies each file into `sessionId`'s chat on `server`. One that can't
 *  be read or taken doesn't keep the question back. Each entry of `files` lists the
 *  paths a reference may mean; the first that exists is the file. */
export async function copyFilesToRemoteChat(
  runtime: {
    parts: { orchestration: Pick<RuntimeOrchestrationPart, 'callOrchestrationWorkerServer'> }
  },
  server: OrchestrationWorkerServer,
  sessionId: string,
  files: readonly (readonly string[])[],
  signal?: AbortSignal
): Promise<RemoteFileCopies> {
  const copies = new Map<string, string | null>()
  if (signal?.aborted) {
    return copies
  }
  const call: AgentSessionAttachmentCall = async (method, params, options) => {
    const callSignal = options?.abort ? undefined : (options?.signal ?? signal)
    callSignal?.throwIfAborted()
    return runtime.parts.orchestration.callOrchestrationWorkerServer(
      server.environmentId,
      method,
      params,
      options?.timeoutMs ?? CALL_TIMEOUT_MS,
      undefined,
      {
        expectedEnvironmentPairingRevision: server.pairingRevision,
        ...(callSignal ? { signal: callSignal } : {})
      }
    )
  }
  for (const candidates of files) {
    if (signal?.aborted) {
      break
    }
    try {
      const found = await firstExisting(candidates)
      if (signal?.aborted) {
        break
      }
      if (!found || copies.has(found.path)) {
        continue
      }
      const { path, info } = found
      copies.set(path, null)
      if (!info.isFile() || info.size > AGENT_SESSION_ATTACHMENT_MAX_BYTES) {
        continue
      }
      const bytes = await readFile(path, signal ? { signal } : undefined)
      const stored = await uploadBufferWith(
        call,
        sessionId,
        remoteFileName(path),
        bytes,
        signal ? { signal } : undefined
      )
      copies.set(path, stored.path)
    } catch (error) {
      if (signal?.aborted) {
        break
      }
      console.warn('[bot-groups] could not copy a file to a remote member', error)
    }
  }
  return copies
}

async function firstExisting(paths: readonly string[]) {
  for (const path of paths) {
    const info = await stat(path).catch(() => null)
    if (info) {
      return { path, info }
    }
  }
  return null
}
