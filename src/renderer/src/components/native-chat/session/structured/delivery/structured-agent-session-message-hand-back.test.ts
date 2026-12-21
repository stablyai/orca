// @vitest-environment happy-dom
import {
  stageStructuredLaunchPrompt,
  takeBackLegacyStructuredLaunchPrompts
} from '@/lib/agent-session/launch/structured-agent-session-staged-prompt'
import { settleStructuredAgentLaunchPrompt } from '@/lib/agent-session/launch/structured-agent-session-launch-prompt'
import { hydrateNativeChatComposerDrafts } from '../../../drafts/native-chat-composer-draft-load'
import { nativeChatComposerDraftWritesSettled } from '../../../drafts/native-chat-composer-draft-persistence'
import {
  stageNativeChatDraftFile,
  detachNativeChatStagedFiles,
  isNativeChatStagedFileInScope
} from '../../../drafts/native-chat-draft-attachment-staging'
import { updateNativeChatComposerDraft } from '../../../drafts/native-chat-composer-draft-store'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '../../../drafts/native-chat-composer-draft-storage'
import { nativeChatAttachmentSpans } from '../../../../../../../shared/native-chat/attachments/native-chat-text-attachment-references'
import { structuredAgentSessionSendBody } from '../../../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { stagedInputPaths } from '../../../drafts/native-chat-staged-upload-queue'
import { rewriteUploadedStagedInput } from '../../../drafts/native-chat-staged-upload-failure'
import {
  pickedAudioFiles,
  captureComposerFiles
} from '../../../drafts/native-chat-audio-references'
import type { JSONContent } from '@tiptap/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { FILE_REFERENCE_NODE } from '../../../composer/editor/native-chat-prompt-document-text'
import { readNativeChatComposerDraft } from '../../../drafts/native-chat-composer-draft-store'
import { clearNativeChatComposerDraftsForTests } from '../../../drafts/native-chat-draft-reset'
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

  it('restores outside file references as chips while excluding fenced code references', () => {
    const fencedBlocks = Array.from(
      { length: 2000 },
      (_, index) => `\`\`\`ts\nimport x${index} from '@/code/ignored-${index}.ts'\n\`\`\``
    ).join('\n')
    const text = `${fencedBlocks}\nplease review @/Users/alex/Downloads/report.pdf`

    expect(
      returnMessageToComposer('agent-session:hand-back-fences', 'msg-1', [{ type: 'text', text }])
    ).toBe(true)

    const draft = readNativeChatComposerDraft('agent-session:hand-back-fences')
    expect(draft.text).toBe(text)
    expect(collectFileChips(draft.document)).toEqual([
      { path: '/Users/alex/Downloads/report.pdf', token: '@/Users/alex/Downloads/report.pdf' }
    ])
  })

  it('skips chip restoration when returned text contains no @ token', () => {
    const text = '```\nconst plain = 1\n```\nno attachments here'
    expect(
      returnMessageToComposer('agent-session:hand-back-plain', 'msg-2', [{ type: 'text', text }])
    ).toBe(true)

    const draft = readNativeChatComposerDraft('agent-session:hand-back-plain')
    expect(draft.text).toBe(text)
    expect(collectFileChips(draft.document)).toEqual([])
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

it('keeps both original selections when the first launch upload stops before handoff', async () => {
  for (const stop of [true, false]) {
    const sessionId = stop ? 'stop-launch' : 'failed-launch'
    const scope = `agent-session:${sessionId}`
    const text = '@/client/a.wav then @/client/a.wav and @"/client/语 音.mp3"'
    const pickedAudio = nativeChatAttachmentSpans(text).slice(1)
    const prepare = Object.assign(
      async () => {
        throw new Error('Second upload failed')
      },
      { pickedAudio }
    )
    const stagedPrompt = stageStructuredLaunchPrompt(sessionId, text, { prepare })
    try {
      if (stop) {
        takeBackLegacyStructuredLaunchPrompts(sessionId)
      } else {
        const result = await settleStructuredAgentLaunchPrompt({
          launchResult: Promise.resolve({ sessionId, fence: 1 }),
          target: { kind: 'environment', environmentId: 'fixture' },
          options: { prompt: text },
          stagedPrompt
        })
        expect(result?.inComposer).toBe(true)
      }
      const draft = readNativeChatComposerDraft(scope)
      expect(draft.text).toBe(text)
      expect(pickedAudioFiles(draft.document, draft.text).picked).toEqual(pickedAudio)
      for (const { path } of pickedAudio) {
        expect(isNativeChatStagedFileInScope(scope, path)).toBe(true)
      }
    } finally {
      detachNativeChatStagedFiles(scope)
      clearNativeChatComposerDraftsForTests()
    }
  }
})
