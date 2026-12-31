// @vitest-environment happy-dom
import {
  reserveStructuredAgentSessionSend,
  resetStructuredAgentSessionSendsForTests,
  sendStructuredAgentSessionMessage,
  stopStructuredAgentSessionPendingSend
} from './structured-agent-session-message-sender'
import { hydrateNativeChatComposerDrafts } from '@/store/native-chat/drafts/native-chat-composer-draft-load'
import { nativeChatComposerDraftWritesSettled } from '@/store/native-chat/drafts/native-chat-composer-draft-persistence'
import {
  captureNativeChatStagedInput,
  stageNativeChatDraftFile,
  reconcileNativeChatStagedDraft,
  detachNativeChatStagedFiles,
  isNativeChatStagedFileInScope
} from '@/store/native-chat/drafts/native-chat-draft-attachment-staging'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import { nativeChatAttachmentSpans } from '#shared/native-chat/attachments/native-chat-text-attachment-references'
import { structuredAgentSessionSendBody } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import { stagedInputPaths } from '@/store/native-chat/drafts/native-chat-staged-upload-queue'
import { rewriteUploadedStagedInput } from '@/store/native-chat/drafts/native-chat-staged-upload-failure'
import {
  pickedAudioFiles,
  captureComposerFiles
} from '@/store/native-chat/drafts/native-chat-audio-references'
import type { JSONContent } from '@tiptap/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FILE_REFERENCE_NODE } from '@/store/native-chat/drafts/native-chat-prompt-document-text'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { clearNativeChatComposerDraftsForTests } from '@/store/native-chat/drafts/native-chat-draft-reset'
import {
  returnMessageToComposer,
  handBackStructuredAgentSessionMessage
} from './structured-agent-session-message-hand-back'

function collectFileChips(node: JSONContent | undefined): { path?: string; token?: string }[] {
  if (!node) {
    return []
  }
  const chips: { path?: string; token?: string }[] = []
  if (node.type === FILE_REFERENCE_NODE) {
    chips.push({
      path: typeof node.attrs?.path === 'string' ? node.attrs.path : undefined,
      token: typeof node.attrs?.token === 'string' ? node.attrs.token : undefined
    })
  }
  for (const child of node.content ?? []) {
    chips.push(...collectFileChips(child))
  }
  return chips
}

describe('returnMessageToComposer file chip restoration', () => {
  beforeEach(() => {
    localStorage.clear()
    clearNativeChatComposerDraftsForTests()
  })

  it('restores only the non-code occurrence when the same path appears inside and outside a fence or inline code span', () => {
    const text = '```\n@/tmp/report.pdf\n```\n@/tmp/report.pdf\n`@/tmp/inline.pdf` @/tmp/inline.pdf'
    expect(
      returnMessageToComposer('agent-session:hand-back-same-path', 'msg-3', [
        { type: 'text', text }
      ])
    ).toBe(true)

    const draft = readNativeChatComposerDraft('agent-session:hand-back-same-path')
    expect(draft.text).toBe(text)
    expect(collectFileChips(draft.document)).toEqual([
      { path: '/tmp/report.pdf', token: '@/tmp/report.pdf' },
      { path: '/tmp/inline.pdf', token: '@/tmp/inline.pdf' }
    ])
    const paragraphs = draft.document?.content ?? []
    expect(paragraphs[1]?.content).toEqual([{ type: 'text', text: '@/tmp/report.pdf' }])
    expect(paragraphs[3]?.content).toEqual([
      { type: FILE_REFERENCE_NODE, attrs: { token: '@/tmp/report.pdf', path: '/tmp/report.pdf' } }
    ])
    expect(paragraphs[4]?.content).toEqual([
      { type: 'text', text: '`@/tmp/inline.pdf` ' },
      { type: FILE_REFERENCE_NODE, attrs: { token: '@/tmp/inline.pdf', path: '/tmp/inline.pdf' } }
    ])
  })

  it('rewrites only picked occurrences even with typed duplicates and a longer path', () => {
    const path = '/client/a.wav'
    const token = '@/client/a.wav'
    const prefix = '@/client/a.wav @/client/a.wav.bak '
    const text = `${prefix}${token} ${token}`
    const pill = { type: FILE_REFERENCE_NODE, attrs: { pickedFile: true, token, path } }
    const doc = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: prefix }, pill, { type: 'text', text: ' ' }, pill]
        }
      ]
    }
    const files = new Set([path])
    const { picked } = pickedAudioFiles(doc, text)
    expect(stagedInputPaths(files, { text }, picked)).toEqual([path])
    expect(stagedInputPaths(files, { text }, pickedAudioFiles(undefined, text).picked)).toEqual([])
    const uploaded = new Map([[path, '/host/a.wav']])
    const plain = rewriteUploadedStagedInput({ text }, uploaded, picked, false)
    expect(plain.text).toBe('@/client/a.wav @/client/a.wav.bak @/host/a.wav @/host/a.wav')
    expect(plain.audioRefs).toBeUndefined()
    const native = rewriteUploadedStagedInput({ text }, uploaded, picked, true)
    expect(native.text).toBe(plain.text)
    expect(native.audioRefs?.map((span) => span.path)).toEqual(['/host/a.wav', '/host/a.wav'])
    const combined = rewriteUploadedStagedInput(
      {
        text: `${text} @/host/b.ogg`,
        audioRefs: nativeChatAttachmentSpans(`${text} @/host/b.ogg`, (p) => p === '/host/b.ogg')
      },
      uploaded,
      picked,
      true
    )
    expect(combined.audioRefs?.at(-1)?.start).toBe(plain.text.length + 1)
    const sent = structuredAgentSessionSendBody(native.text, [], [], native.audioRefs)
    expect(sent.blocks.filter((b) => b.type === 'text' && b.audioPath)).toHaveLength(1)
  })

  it('keeps committed audio only in its owning conversation after refusal and rewind', async () => {
    const path = '/host/agent-session-attachments/00000000-1111-2222-3333-444444444444/clip.ogg'
    const text = `listen @${path} now`
    const body = structuredAgentSessionSendBody(text, [], [], nativeChatAttachmentSpans(text))
    for (const sessionId of ['refusal', 'rewind']) {
      const scope = `agent-session:${sessionId}`
      const session = { sessionId, runtimeEnvironmentId: null }
      if (sessionId === 'refusal') {
        handBackStructuredAgentSessionMessage(sessionId, 'id', body)
      } else {
        returnMessageToComposer(scope, 'rewind', body.blocks)
      }
      const draft = readNativeChatComposerDraft(scope)
      expect(draft.text).toBe(text)
      const files = captureComposerFiles(scope, draft.document, { text }, session, true)
      const prepared = await files?.prepare({ text }, () => true)
      expect(prepared?.audioRefs).toEqual(nativeChatAttachmentSpans(text))
      expect(structuredAgentSessionSendBody(text, [], [], prepared?.audioRefs)).toEqual(body)
      expect(pickedAudioFiles(draft.document, text, 'another').restored).toEqual([])
      expect(pickedAudioFiles(draft.document, 'removed', sessionId).restored).toEqual([])
      files?.release()
      const prefix = `@${path} `
      const repeated = `${prefix}${text} @${path}`
      const document = structuredClone(draft.document!)
      const children = document.content![0].content!
      children.unshift({ type: 'text', text: prefix })
      children.push({ type: 'text', text: ` @${path}` })
      const clips = pickedAudioFiles(document, repeated, sessionId)
      const rewritten = rewriteUploadedStagedInput(
        { text: repeated, audioRefs: clips.restored },
        new Map(),
        [],
        true
      )
      expect(
        structuredAgentSessionSendBody(rewritten.text, [], [], rewritten.audioRefs).blocks
      ).toEqual([
        { type: 'text', text: `${prefix}listen ` },
        { type: 'text', text: `@${path}`, audioPath: path },
        { type: 'text', text: ` now @${path}` }
      ])
    }
  })
})

it('restores only staged audio in the saved conversation after a cold reload', async () => {
  const scope = 'agent-session:reload'
  const path = '/client/clip.wav'
  const token = '@/client/clip.wav'
  const text = `${token} and ${token}`
  const content = [
    { type: 'text', text: `${token} and ` },
    { type: FILE_REFERENCE_NODE, attrs: { token, path, pickedFile: true } }
  ]
  const document = { type: 'doc', content: [{ type: 'paragraph', content }] }
  const storage = createMemoryNativeChatComposerDraftStorage()
  clearNativeChatComposerDraftsForTests()
  setNativeChatComposerDraftStorageForTests(storage)
  try {
    await hydrateNativeChatComposerDrafts()
    stageNativeChatDraftFile(scope, path)
    updateNativeChatComposerDraft(scope, { text, document }, 'immediate')
    await nativeChatComposerDraftWritesSettled()
    detachNativeChatStagedFiles(scope)
    clearNativeChatComposerDraftsForTests()
    setNativeChatComposerDraftStorageForTests(storage)
    const saved = storage.drafts.get(scope)!
    storage.drafts.set('agent-session:other', structuredClone(saved))
    await hydrateNativeChatComposerDrafts()
    const draft = readNativeChatComposerDraft(scope)
    expect(isNativeChatStagedFileInScope(scope, path)).toBe(true)
    expect(isNativeChatStagedFileInScope('agent-session:other', path)).toBe(false)
    expect(pickedAudioFiles(draft.document, draft.text).picked.map((p) => p.start)).toEqual([22])
  } finally {
    detachNativeChatStagedFiles(scope)
    clearNativeChatComposerDraftsForTests()
  }
})

it('returns just the picked local occurrence when an agent sends files as text', async () => {
  const sessionId = 'local-refusal'
  const scope = 'agent-session:local-refusal'
  const text = '@/client/a.wav and @/client/a.wav'
  const picked = nativeChatAttachmentSpans(text).slice(1)
  clearNativeChatComposerDraftsForTests()
  setNativeChatComposerDraftStorageForTests(createMemoryNativeChatComposerDraftStorage())
  await hydrateNativeChatComposerDrafts()
  stageNativeChatDraftFile(scope, '/client/a.wav')
  const files = captureComposerFiles(
    scope,
    undefined,
    { text },
    { sessionId, runtimeEnvironmentId: null },
    false,
    { picked, restored: [] }
  )!
  try {
    const slot = reserveStructuredAgentSessionSend({
      sessionId,
      text,
      prepareAttachments: files.prepare
    })!
    reconcileNativeChatStagedDraft(scope)
    slot.prepare(await files.prepare({ text }, slot.active))
    slot.fail('refused')
    files.release()
    const draft = readNativeChatComposerDraft(scope)
    expect(pickedAudioFiles(draft.document, draft.text).picked).toEqual(picked)
  } finally {
    resetStructuredAgentSessionSendsForTests()
    detachNativeChatStagedFiles(scope)
    clearNativeChatComposerDraftsForTests()
  }
})

it('drops the last restored attachment when another window clears the draft', async () => {
  const scope = 'agent-session:foreign'
  const path = '/client/a.wav'
  const token = '@/client/a.wav'
  const pill = { type: FILE_REFERENCE_NODE, attrs: { path, token, pickedFile: true } }
  const storage = createMemoryNativeChatComposerDraftStorage()
  storage.drafts.set(scope, {
    text: token,
    savedAt: 1,
    images: [],
    stagedAudio: { scope, paths: [path] },
    document: { type: 'doc', content: [{ type: 'paragraph', content: [pill] }] }
  })
  clearNativeChatComposerDraftsForTests()
  setNativeChatComposerDraftStorageForTests(storage)
  const other = new BroadcastChannel('orca-native-chat-composer-drafts')
  try {
    await hydrateNativeChatComposerDrafts()
    expect(isNativeChatStagedFileInScope(scope, path)).toBe(true)
    storage.drafts.delete(scope)
    other.postMessage({ scopeKey: scope })
    await vi.waitFor(() => expect(readNativeChatComposerDraft(scope).text).toBe(''))
    expect(
      captureComposerFiles(
        scope,
        undefined,
        { text: 'plain' },
        { sessionId: 'foreign', runtimeEnvironmentId: 'remote' },
        true
      )
    ).toBeUndefined()
  } finally {
    other.close()
    detachNativeChatStagedFiles(scope)
    clearNativeChatComposerDraftsForTests()
  }
})

it('returns the committed copy and the unfinished pick when stopped during upload', async () => {
  const sessionId = 'stopped'
  const scope = 'agent-session:stopped'
  const text = '@/a.wav then @/a.wav and @/b.wav'
  const pickedAudio = nativeChatAttachmentSpans(text).slice(1)
  const path = '/host/agent-session-attachments/00000000-1111-2222-3333-444444444444/a.wav'
  const second = Promise.withResolvers<{ text: string }>()
  const prepareAttachments = Object.assign(() => second.promise, {
    pickedAudio,
    committedAudio: () =>
      rewriteUploadedStagedInput({ text }, new Map([['/a.wav', path]]), pickedAudio, true)
  })
  try {
    const sent = sendStructuredAgentSessionMessage({
      sessionId,
      target: { kind: 'local' },
      text,
      prepareAttachments
    })!
    expect(stopStructuredAgentSessionPendingSend(sessionId, sent.clientMessageId)).toBe(true)
    second.resolve({ text })
    expect(await sent.outcome).toBe('returned')
    const draft = readNativeChatComposerDraft(scope)
    expect(draft.text).toBe(`@/a.wav then @${path} and @/b.wav`)
    const files = pickedAudioFiles(draft.document, draft.text, sessionId)
    expect(files.restored.map((span) => span.path)).toEqual([path])
    expect(files.picked.map((span) => span.path)).toEqual(['/b.wav'])
  } finally {
    resetStructuredAgentSessionSendsForTests()
    detachNativeChatStagedFiles(scope)
    clearNativeChatComposerDraftsForTests()
  }
})

const upload = vi.hoisted(() => vi.fn())
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: upload }))

it('retries only the unfinished local selection after the first source disappears', async () => {
  const session = { sessionId: 'partial', runtimeEnvironmentId: null }
  const scope = 'agent-session:partial'
  const text = '@/a.wav then @/a.wav and @/b.wav'
  const picked = nativeChatAttachmentSpans(text).slice(1)
  for (const { path } of picked) {
    stageNativeChatDraftFile(scope, path)
  }
  const files = captureNativeChatStagedInput(scope, { text }, picked)
  let retry = false
  vi.stubGlobal('window', {
    api: {
      fs: {
        stat: async ({ filePath }: { filePath: string }) => {
          if (retry && filePath === '/a.wav') {
            throw new Error('source removed')
          }
          return { size: 1, mtime: 1 }
        },
        readFileChunk: async () => ({
          size: 1,
          mtime: 1,
          ctime: 1,
          bytesRead: 1,
          contentBase64: 'AA=='
        })
      }
    }
  })
  upload.mockImplementation(async (_, method: string, { name, uploadId }) => {
    if (method.endsWith('uploadStart')) {
      return { uploadId: name }
    }
    if (method.endsWith('uploadCommit')) {
      if (uploadId === 'b.wav' && !retry) {
        throw new Error('second upload failed')
      }
      return { path: `/stored/${uploadId}` }
    }
    return undefined
  })
  try {
    const prepare = () => files.prepare({ text }, session, { codexAudio: true })
    await expect(prepare()).rejects.toThrow('second upload failed')
    expect(files.committedAudio?.('other')).toBeUndefined()
    const partial = files.committedAudio?.(session.sessionId)
    expect(partial?.text).toBe('@/a.wav then @/stored/a.wav and @/b.wav')
    expect(partial?.pickedAudio?.map(({ start }) => start)).toEqual([32])
    retry = true
    const result = await prepare()
    expect(result.text).toBe('@/a.wav then @/stored/a.wav and @/stored/b.wav')
    expect(result.audioRefs?.map((ref) => ref.path)).toEqual(['/stored/a.wav', '/stored/b.wav'])
  } finally {
    vi.unstubAllGlobals()
    files.release()
    detachNativeChatStagedFiles(scope)
  }
})
