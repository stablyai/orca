import type { AgentSessionAttachmentPathUploadResult } from '../../../../../shared/agent-session/agent-session-attachments'
import {
  browserAttachmentReferencesIn,
  readBrowserAttachmentFile
} from '@/lib/files/drop/browser-attachment-files'
import { nativeChatTextAttachmentParts } from '../../../../../shared/native-chat/attachments/native-chat-text-attachment-references'

/** These browser attachments can't be read here: the send is refused and given back with them marked. */
export class NativeChatUnreadableStagedFiles extends Error {
  constructor(readonly tokens: ReadonlySet<string>) {
    super('Some attachments could not be read.')
  }
}

/** The send this prepared was stopped, dropped or its whole draft removed meanwhile: nothing to give back. */
export class NativeChatSendAttemptSuperseded extends Error {
  constructor() {
    super('The send was superseded.')
  }
}

class StagedUploadUnreadable extends Error {
  constructor(readonly token: string) {
    super('')
  }
}

/**
 * A bare (or unclosed) browser reference ending right against an enclosing quote (`@"draft @<file>"`) keeps
 * that quote; a closed quoted reference's last character is its own, never stripped.
 */
const withoutClosingQuote = ({
  token,
  bare
}: {
  token: string
  bare: boolean
}): string | undefined => (bare && /["']$/.test(token) ? token.slice(0, -1) : undefined)

/**
 * The staged file a browser reference means: its exact token, or, when that isn't staged and the reference
 * is bare, the staged file named as it is without the trailing quote. The scan stays stateless (a name like
 * `bob's.pdf` stays whole); the span and the staged keys decide.
 */
function stagedBrowserReference(
  reference: { token: string; bare: boolean },
  staged: (path: string) => boolean
): string {
  const unquoted = withoutClosingQuote(reference)
  return !staged(reference.token) && unquoted !== undefined && staged(unquoted)
    ? unquoted
    : reference.token
}

/** The staged file each browser reference in `text` means, in order (see `stagedBrowserReference`). */
export function stagedBrowserReferencesIn(
  text: string,
  staged: (path: string) => boolean
): string[] {
  return browserAttachmentReferencesIn(text).map((reference) =>
    stagedBrowserReference(reference, staged)
  )
}

/**
 * Paths `text` names: ordinary `@` references, and browser files by the outbound guards' own scan, a bare one
 * also as it is without a trailing quote, so a staged file named that way counts (see `stagedBrowserReference`).
 */
export function stagedTextReferences(text: string, accept: (path: string) => boolean): string[] {
  return [
    ...nativeChatTextAttachmentParts(text, true, accept).flatMap((part) =>
      part.path ? [part.path] : []
    ),
    ...browserAttachmentReferencesIn(text)
      .flatMap((reference) => {
        const unquoted = withoutClosingQuote(reference)
        return unquoted === undefined ? [reference.token] : [reference.token, unquoted]
      })
      .filter(accept)
  ]
}

type StagedTokenOwner = { paths: ReadonlySet<string>; unreadable: Set<string>; revoked?: true }

/**
 * One prepare attempt's custody checks. Every wait goes through `settled`, which ends the attempt quietly
 * once it was stopped or dropped, or its whole draft was released (a chip removal is not: the attempt's
 * lease keeps that file), whatever the wait answered, so a failure never hands back a removed draft.
 * `refuse` marks the dead tokens still staged, so they stay dead until they leave staging, then throws.
 */
export function browserTokenAttempt(
  owner: () => StagedTokenOwner | undefined,
  tokens: readonly string[],
  active: () => boolean
): {
  settled: <V>(wait: Promise<V>) => Promise<V>
  refuse: (unreadable: ReadonlySet<string>) => never
} {
  const atStart = owner()
  const stagedAtStart = tokens.filter((token) => atStart?.paths.has(token))
  const assertCurrent = (): void => {
    const current = owner()
    if (
      !active() ||
      (current && (current.revoked || stagedAtStart.some((token) => !current.paths.has(token))))
    ) {
      throw new NativeChatSendAttemptSuperseded()
    }
  }
  return {
    settled: async (wait) => {
      try {
        return await wait
      } finally {
        assertCurrent()
      }
    },
    refuse: (unreadable) => {
      const current = owner()
      for (const token of unreadable) {
        if (current?.paths.has(token)) {
          current.unreadable.add(token)
        }
      }
      throw new NativeChatUnreadableStagedFiles(unreadable)
    }
  }
}

/**
 * Tokens of a send that can't be sent, all known before any host call so a host outage never hides one:
 * not staged in its draft, no File in this renderer, already marked, or refused by a one-byte local read.
 */
export async function findDeadBrowserTokens(
  tokens: readonly string[],
  owner: { paths: ReadonlySet<string>; unreadable: ReadonlySet<string> } | undefined
): Promise<Set<string>> {
  const dead = new Set<string>()
  const live: { token: string; file: File }[] = []
  for (const token of tokens) {
    const file = readBrowserAttachmentFile(token)
    if (!file || !owner?.paths.has(token) || owner.unreadable.has(token)) {
      dead.add(token)
    } else {
      live.push({ token, file })
    }
  }
  // Parallel and local; a zero-length file reads nothing here, so the upload's own read stays the backstop.
  const reads = await Promise.allSettled(live.map(({ file }) => file.slice(0, 1).arrayBuffer()))
  reads.forEach((read, index) => {
    if (read.status === 'rejected') {
      dead.add(live[index].token)
    }
  })
  return dead
}

/** One upload result indexed once, so each source's lookup is constant time. */
export function indexStagedUploadResult(result: AgentSessionAttachmentPathUploadResult): {
  uploaded: Map<string, string>
  failed: Map<string, AgentSessionAttachmentPathUploadResult['failed'][number]>
} {
  return {
    uploaded: new Map(result.uploaded.map((file) => [file.sourcePath, file.path])),
    failed: new Map(result.failed.map((file) => [file.sourcePath, file]))
  }
}

/** The stored path for `source`, or a typed rejection that tells an unreadable file from a host failure. */
export function stagedUploadPath(
  indexed: ReturnType<typeof indexStagedUploadResult>,
  source: string
): string {
  const stored = indexed.uploaded.get(source)
  if (stored !== undefined) {
    return stored
  }
  const failure = indexed.failed.get(source)
  if (failure?.kind === 'unreadable') {
    throw new StagedUploadUnreadable(source)
  }
  throw new Error(failure?.reason || 'Some attachments could not be uploaded.')
}

/** Wait for every upload of a send; unreadable files outrank host failures, and healthy uploads stay cached. */
export async function settleStagedUploads(pending: ReadonlyMap<string, Promise<string>>): Promise<{
  uploaded: Map<string, string>
  unreadable: Set<string>
  hostFailure?: { error: unknown }
}> {
  const settled = await Promise.allSettled(
    [...pending].map(async ([path, saved]) => [path, await saved] as const)
  )
  const uploaded = new Map<string, string>()
  const unreadable = new Set<string>()
  let hostFailure: { error: unknown } | undefined
  for (const result of settled) {
    if (result.status === 'fulfilled') {
      uploaded.set(result.value[0], result.value[1])
    } else if (result.reason instanceof StagedUploadUnreadable) {
      unreadable.add(result.reason.token)
    } else {
      hostFailure ??= { error: result.reason }
    }
  }
  return { uploaded, unreadable, ...(hostFailure ? { hostFailure } : {}) }
}
