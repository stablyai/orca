// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import {
  holdBrowserAttachmentFiles,
  readBrowserAttachmentFile
} from '@/lib/files/drop/browser-attachment-files'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import type { AgentSessionAttachmentPathUploadResult } from '../../../../../shared/agent-session/agent-session-attachments'
import {
  captureNativeChatStagedInput,
  hasNativeChatStagedFiles,
  moveNativeChatStagedFiles,
  reconcileNativeChatStagedDraft,
  releaseNativeChatStagedFiles,
  stageNativeChatDraftFile,
  type NativeChatStagedInput
} from './native-chat-draft-attachment-staging'
import { readNativeChatComposerDraft } from './native-chat-composer-draft-store'
import { structuredAgentSessionDraftScopeKey } from './native-chat-draft-scope'
import { clearNativeChatComposerDraftsForTests } from './native-chat-draft-reset'
import {
  resetStructuredAgentSessionSendsForTests,
  sendStructuredAgentSessionMessage
} from '../session/structured/delivery/structured-agent-session-message-sender'
import { getStructuredAgentSessionPendingSends } from '../session/structured/delivery/structured-agent-session-pending-sends'

vi.mock('@/store', async () => {
  const { create } = await import('zustand')
  return { useAppStore: create(() => ({})) }
})

const SESSION = 'custody-chat'
const scope = structuredAgentSessionDraftScopeKey(SESSION)
const pendingScope = 'pending-worktree-creation:custody'
const session = { sessionId: SESSION, runtimeEnvironmentId: 'paired' }

afterEach(() => {
  releaseNativeChatStagedFiles(scope)
  releaseNativeChatStagedFiles(pendingScope)
  resetStructuredAgentSessionSendsForTests()
  clearNativeChatComposerDraftsForTests()
  useAppStore.setState({ unifiedTabsByWorktree: {} })
  replaceRuntimeEnvironmentRevisions([])
  vi.unstubAllGlobals()
})

/** A held File whose reads follow `reads` in turn, the last repeating; real reads when none. */
function heldFile(name: string, reads: (() => Promise<ArrayBuffer>)[] = []): string {
  const file = new File(['bytes'], name)
  let index = 0
  if (reads.length > 0) {
    Object.defineProperty(file, 'slice', {
      value: () => ({ arrayBuffer: reads[Math.min(index++, reads.length - 1)] })
    })
  }
  return holdBrowserAttachmentFiles([file])[0]
}

const readable = (): Promise<ArrayBuffer> => Promise.resolve(new ArrayBuffer(1))
const refused = (): Promise<ArrayBuffer> => Promise.reject(new DOMException('', 'NotReadableError'))

/** One send attempt as the composer runs it: capture, prepare, then let go of its lease. */
async function attempt(
  scopeKey: string,
  input: NativeChatStagedInput,
  active?: () => boolean
): Promise<NativeChatStagedInput> {
  const staged = captureNativeChatStagedInput(scopeKey, input)
  try {
    return await staged.prepare(input, session, active)
  } finally {
    staged.release()
  }
}

async function refusal(prepared: Promise<unknown>): Promise<unknown> {
  return prepared.then(
    () => null,
    (error: unknown) => error
  )
}

// Judged only by what callers see (a refusal naming its files), so the same test runs against any build.
async function unreadableTokens(prepared: Promise<unknown>): Promise<string[]> {
  const error = await refusal(prepared)
  const tokens =
    error instanceof Error && 'tokens' in error && error.tokens instanceof Set
      ? [...error.tokens].map(String)
      : null
  expect(tokens, `expected a refusal naming unreadable files, got ${String(error)}`).not.toBeNull()
  return (tokens ?? []).sort()
}

/** Ended with nothing to send and nothing named: not a prepared message, not an unreadable refusal. */
async function endedQuietly(prepared: Promise<unknown>): Promise<void> {
  const error = await refusal(prepared)
  expect(error).toBeInstanceOf(Error)
  expect(error).not.toBeInstanceOf(TypeError)
  expect(error).not.toHaveProperty('tokens')
}

const fileName = (token: string): string => token.slice(token.lastIndexOf('/') + 1)

/** A paired chat whose host stores each upload under its file name, unless `upload` answers. */
function pairedChat(
  options: {
    upload?: (paths: string[]) => Promise<AgentSessionAttachmentPathUploadResult>
    hostUp?: boolean
  } = {}
): { secondHostCall: Promise<void> } {
  const secondHostCall = Promise.withResolvers<void>()
  let hostCalls = 0
  const upload =
    options.upload ??
    (async (paths: string[]) => ({
      uploaded: paths.map((sourcePath) => ({
        sourcePath,
        path: `/paired/${fileName(sourcePath)}`
      })),
      skipped: [],
      failed: []
    }))
  vi.stubGlobal('api', {
    runtimeEnvironments: {
      call: async () => {
        hostCalls += 1
        if (hostCalls === 2) {
          secondHostCall.resolve()
        }
        if (options.hostUp === false) {
          throw new Error('host unreachable')
        }
        return {
          ok: true,
          result: { capabilities: ['agent-session.attachments.v1'], runtimeId: 'paired-runtime' }
        }
      }
    },
    fs: {
      uploadPathsToAgentSessionAttachments: ({ paths }: { paths: string[] }) => upload(paths)
    }
  })
  replaceRuntimeEnvironmentRevisions([{ id: 'paired', createdAt: 1 }])
  useAppStore.setState({
    unifiedTabsByWorktree: {
      'custody-workspace': [
        {
          id: 'custody-tab',
          entityId: SESSION,
          groupId: 'custody-group',
          worktreeId: 'custody-workspace',
          executionHostId: 'runtime:paired',
          contentType: 'agent-session',
          label: 'Test chat',
          customLabel: null,
          color: null,
          sortOrder: 0,
          createdAt: 0
        }
      ]
    }
  })
  return { secondHostCall: secondHostCall.promise }
}

it('never lets a browser token leave, across restoration, ownership loss and callers that skip prepare', async () => {
  // A restored or adopted draft: tokens with no staging and no File here, one quoted with a space.
  const image = 'orca-browser-file:restored-1/shot.png'
  const reference = 'orca-browser-file:restored-2/my notes.pdf'
  const text = `see @"${reference}"`
  // No host exists: reaching one would fail differently, so this refusal comes before any host call.
  expect(await unreadableTokens(attempt(scope, { text, attachments: [{ path: image }] }))).toEqual(
    [image, reference].sort()
  )

  // A caller that never prepares: the outbound guard gives it back instead of sending a token.
  const sent = sendStructuredAgentSessionMessage({
    sessionId: SESSION,
    target: { kind: 'environment', environmentId: 'paired' },
    text,
    attachments: [{ path: image, previewUri: '' }]
  })
  expect(await sent?.outcome).toBe('returned')
  expect(getStructuredAgentSessionPendingSends(SESSION)).toEqual([])
  const draft = readNativeChatComposerDraft(scope)
  expect(draft.text).toContain(`@"${reference}"`)
  expect(draft.images.map(({ path, unavailableName }) => ({ path, unavailableName }))).toEqual([
    { path: '', unavailableName: 'shot.png' }
  ])
})

it('finds every unreadable file in one Send, ahead of host failures, sharing in-flight uploads and keeping healthy ones', async () => {
  // Its one-byte check passes; the upload's own read then fails, which the uploader reports typed.
  const late = heldFile('late.png')
  const healthy = heldFile('healthy.png')
  stageNativeChatDraftFile(scope, late)
  stageNativeChatDraftFile(scope, healthy)
  const answer = Promise.withResolvers<AgentSessionAttachmentPathUploadResult>()
  const firstUpload = Promise.withResolvers<void>()
  let uploaded = false
  // A second upload of the same files would fail: sharing the first one is the only way through.
  const host = pairedChat({
    upload: () => {
      if (uploaded) {
        return Promise.reject(new Error('uploaded twice'))
      }
      uploaded = true
      firstUpload.resolve()
      return answer.promise
    }
  })
  const input = { text: '', attachments: [{ path: late }, { path: healthy }] }
  // Two attempts share one in-flight upload; its unreadable result reaches both, typed.
  const first = attempt(scope, input)
  await firstUpload.promise
  const second = attempt(scope, input)
  await host.secondHostCall
  // Let the second attempt reach the in-flight upload before it answers.
  await new Promise((resolve) => setTimeout(resolve, 0))
  answer.resolve({
    uploaded: [{ sourcePath: healthy, path: '/paired/attachments/healthy.png' }],
    skipped: [],
    failed: [{ sourcePath: late, reason: '', kind: 'unreadable' }]
  })
  expect(await unreadableTokens(first)).toEqual([late])
  expect(await unreadableTokens(second)).toEqual([late])
  // The healthy upload was kept, not replaced: sending it alone needs no second upload.
  const alone = await attempt(scope, { text: '', attachments: [{ path: healthy }] })
  expect(alone.attachments?.map(({ path }) => path)).toEqual(['/paired/attachments/healthy.png'])

  // A file the browser refuses outranks a host that is down: it is named, not hidden behind the host.
  const refusedFile = heldFile('refused.png', [refused])
  stageNativeChatDraftFile(scope, refusedFile)
  pairedChat({ hostUp: false })
  expect(
    await unreadableTokens(
      attempt(scope, { text: '', attachments: [{ path: refusedFile }, { path: healthy }] })
    )
  ).toEqual([refusedFile])
})

it('keeps custody through moves, cancels on a whole-draft release, and keeps a dead token dead until it leaves', async () => {
  // A move is followed and carries the mark: the file reading again later does not revive the token.
  const moved = heldFile('moved.pdf', [refused, readable])
  stageNativeChatDraftFile(pendingScope, moved)
  const reference = { text: `@${moved}` }
  expect(await unreadableTokens(attempt(pendingScope, reference))).toEqual([moved])
  moveNativeChatStagedFiles(pendingScope, scope)
  // No host exists here: a revived token would reach for one and fail differently.
  expect(await unreadableTokens(attempt(scope, reference))).toEqual([moved])

  // Reattaching makes a new, live token; the old reference stays dead until it is removed.
  const reattached = heldFile('moved.pdf')
  stageNativeChatDraftFile(scope, reattached)
  expect(await unreadableTokens(attempt(scope, { text: `@${moved} @${reattached}` }))).toEqual([
    moved
  ])
  reconcileNativeChatStagedDraft(scope, { text: `@${reattached}`, images: [] })
  expect(readBrowserAttachmentFile(moved)).toBeNull()

  // Removing one chip mid-attempt keeps the attempt (its lease holds the file) and its typed text.
  const kept = heldFile('kept.png')
  const removed = heldFile('removed.png')
  stageNativeChatDraftFile(scope, kept)
  stageNativeChatDraftFile(scope, removed)
  pairedChat()
  const submitted = { text: 'typed text', attachments: [{ path: kept }, { path: removed }] }
  const inFlight = attempt(scope, submitted)
  reconcileNativeChatStagedDraft(scope, { text: 'typed text', images: [{ id: 'k', path: kept }] })
  const sent = await inFlight
  expect(sent.text).toBe('typed text')
  expect(sent.attachments?.map(({ path }) => path)).toEqual([
    '/paired/kept.png',
    '/paired/removed.png'
  ])
  // Once the attempt lets go, the removed chip's file is released, not revived.
  expect(readBrowserAttachmentFile(removed)).toBeNull()
  expect(readBrowserAttachmentFile(kept)).not.toBeNull()

  // A stopped attempt leaves no mark; removing the whole draft mid-attempt ends it with nothing to give back.
  const stopped = heldFile('stopped.png', [refused, readable])
  stageNativeChatDraftFile(scope, stopped)
  const lone = { text: '', attachments: [{ path: stopped }] }
  await endedQuietly(attempt(scope, lone, () => false))
  const live = await attempt(scope, lone)
  expect(live.attachments?.map(({ path }) => path)).toEqual(['/paired/stopped.png'])
  const inRemoval = attempt(scope, lone)
  releaseNativeChatStagedFiles(scope)
  await endedQuietly(inRemoval)
  expect(hasNativeChatStagedFiles(scope)).toBe(false)
})
