import {
  stageStructuredLaunchPrompt,
  takeBackLegacyStructuredLaunchPrompts
} from '@/lib/agent-session/launch/structured-agent-session-staged-prompt'
import { settleStructuredAgentLaunchPrompt } from '@/lib/agent-session/launch/structured-agent-session-launch-prompt'
import { nativeChatAttachmentSpans } from '#shared/native-chat/attachments/native-chat-text-attachment-references'
import { serializeNativeChatAgentReferences } from './native-chat-agent-reference-send'
import { agentReferenceToken } from '#shared/orchestration/mailbox/orchestration-agent-reference'
import { captureComposerFiles, pickedAudioFiles } from './native-chat-audio-references'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionAttachmentPathUploadResult } from '#shared/agent-session/agent-session-attachments'
import {
  captureNativeChatStagedInput,
  hasNativeChatStagedFiles,
  isNativeChatStagedFileInScope,
  moveNativeChatStagedFiles,
  noteRestoredNativeChatDraft,
  reconcileNativeChatStagedDraft,
  releaseNativeChatStagedFiles,
  restoreUndoneNativeChatStagedFiles,
  stageNativeChatDraftFile,
  startNativeChatStagedUploads
} from './native-chat-draft-attachment-staging'
import { attachNativeChatLocalAttachmentPaths } from '@/components/native-chat/attachments/intake/native-chat-local-attachment-drop'
import {
  addNativeChatPendingAttachment,
  settleNativeChatPendingAttachmentReferences
} from '@/store/native-chat/attachments/native-chat-pending-attachment-cache'
import {
  getNativeChatStagedUploadState,
  retryNativeChatStagedUpload
} from './native-chat-staged-uploads'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from './native-chat-composer-draft-store'
import { structuredAgentSessionDraftScopeKey } from './native-chat-draft-scope'
import { FILE_REFERENCE_NODE } from './native-chat-prompt-document-text'
import {
  dismissStructuredAgentSessionPendingSend,
  resetStructuredAgentSessionSendsForTests,
  sendStructuredAgentSessionMessage
} from '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-message-sender'

const OWNER = {
  kind: 'runtime-session' as const,
  sessionId: 'session-1',
  environmentId: 'env-1',
  pairingRevision: 1
}

const upload = vi.fn<typeof window.api.fs.uploadPathsToAgentSessionAttachments>()
const capabilities = ['agent-session.attachments.v1', 'agent-session.audio-uploads.v1']

// The host restarted without re-pairing. Only the renderer still sees the old process as ready.
vi.mock('@/store/slices/runtime-status/views/runtime-status-owner', () => ({
  readRuntimeHostStatusEntry: () => ({
    snapshot: {
      verification: 'verified',
      transport: 'ready',
      pairingRevision: 1,
      status: { runtimeId: 'old', capabilities }
    }
  })
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async () => ({
    runtimeId: 'current',
    capabilities
  })
}))

vi.mock('@/store/native-chat/attachments/native-chat-attachment-owner', () => ({
  resolveNativeChatRuntimeSessionAttachmentOwner: () => OWNER
}))

const host = vi.hoisted((): { state: string; regained: Map<string, Set<() => void>> } => ({
  state: 'connected',
  regained: new Map()
}))

vi.mock('@/runtime/hosts/connections/runtime-host-connection-state', () => ({
  runtimeHostConnectionStateForEntry: () => host.state
}))

vi.mock('@/runtime/hosts/display/execution-host-display-label', () => ({
  selectExecutionHostDisplayLabel: () => 'Remote Mac'
}))

vi.mock('@/runtime/hosts/connections/runtime-host-contact-regained', () => ({
  subscribeRuntimeHostContactRegained: (environmentId: string, listener: () => void) => {
    const listeners = host.regained.get(environmentId) ?? new Set()
    host.regained.set(environmentId, listeners)
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
}))

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('native-chat staged remote uploads', () => {
  const scope = 'structured:session-1'

  beforeEach(() => {
    host.state = 'connected'
    upload.mockReset()
    vi.stubGlobal('window', {
      api: {
        fs: {
          uploadPathsToAgentSessionAttachments: upload,
          stat: vi.fn().mockResolvedValue({ isDirectory: false }),
          onAgentSessionAttachmentUploadProgress: () => () => {}
        }
      }
    })
  })

  afterEach(async () => {
    releaseNativeChatStagedFiles(scope)
    // The upload abort handler reads window.api after a dynamic import.
    await vi.dynamicImportSettled()
    vi.unstubAllGlobals()
  })

  it.each(['Retry', 'send'])('rechecks the upload target on %s after handback', async (action) => {
    upload.mockImplementation(async (target) => {
      if (
        target.environmentId !== 'env-1' ||
        target.sessionId !== 'session-1' ||
        target.expectedEnvironmentPairingRevision !== 1
      ) {
        throw new Error('Wrong destination')
      }
      if (target.expectedEnvironmentRuntimeId !== 'current') {
        throw new Error(`Rejected runtime ${target.expectedEnvironmentRuntimeId}`)
      }
      return {
        uploaded: [
          { sourcePath: '/tmp/shot.png', path: '/host/agent-session-attachments/u2/shot.png' }
        ],
        skipped: [],
        failed: []
      }
    })
    stageNativeChatDraftFile(scope, '/tmp/shot.png')
    await startNativeChatStagedUploads(scope, OWNER, ['/tmp/shot.png'])
    await vi.waitFor(() =>
      expect(getNativeChatStagedUploadState('/tmp/shot.png')).toMatchObject({
        status: 'failed',
        reason: 'Rejected runtime old'
      })
    )

    const captured = captureNativeChatStagedInput(scope, {
      text: '',
      attachments: [{ path: '/tmp/shot.png' }]
    })
    // Simulate handBack putting the image back in the draft before onSettled calls release().
    reconcileNativeChatStagedDraft(scope, {
      text: '',
      images: [{ id: 'i1', path: '/tmp/shot.png' }]
    })
    captured.release()
    expect(getNativeChatStagedUploadState('/tmp/shot.png')).toMatchObject({ status: 'failed' })

    if (action === 'Retry') {
      retryNativeChatStagedUpload('/tmp/shot.png')
      await vi.waitFor(() =>
        expect(getNativeChatStagedUploadState('/tmp/shot.png')).toBeUndefined()
      )
    } else {
      const input = { text: '', attachments: [{ path: '/tmp/shot.png' }] }
      const retry = captureNativeChatStagedInput(scope, input)
      const sent = await retry.prepare(input, {
        sessionId: 'session-1',
        runtimeEnvironmentId: 'env-1'
      })
      retry.release()
      expect(sent.attachments).toEqual([{ path: '/host/agent-session-attachments/u2/shot.png' }])
    }
  })

  it('keeps both original selections when the first launch upload stops before handoff', async () => {
    let journal: string | null = null
    vi.stubGlobal('localStorage', {
      getItem: () => journal,
      setItem: (_key: string, value: string) => {
        journal = value
      },
      removeItem: () => {
        journal = null
      }
    })
    for (const stop of [true, false]) {
      const sessionId = stop ? 'stop-launch' : 'failed-launch'
      const scope = `agent-session:${sessionId}`
      const text = '@/client/a.wav then @/client/a.wav and @"/client/语 音.mp3"'
      const pickedAudio = nativeChatAttachmentSpans(text).slice(1)
      const session = { sessionId, runtimeEnvironmentId: 'env-1' }
      upload.mockImplementation(async ({ paths, expectedEnvironmentRuntimeId }) => {
        const stale = !stop && expectedEnvironmentRuntimeId === 'old'
        if (stale && paths.includes('/client/语 音.mp3')) {
          throw new Error('Second upload failed')
        }
        return {
          uploaded: paths.map((sourcePath) => ({
            sourcePath,
            path: sourcePath.replace('/client/', stale ? '/old/' : '/host/')
          })),
          failed: [],
          skipped: []
        }
      })
      const sourceScope = stop ? 'pending:before-transfer' : scope
      for (const { path } of pickedAudio) {
        stageNativeChatDraftFile(sourceScope, path)
      }
      const captured = captureNativeChatStagedInput(sourceScope, { text }, pickedAudio)
      const prepare = Object.assign(
        () => captured.prepare({ text }, session, { codexAudio: true }),
        { pickedAudio }
      )
      const stagedPrompt = stageStructuredLaunchPrompt(sessionId, text, { prepare })
      try {
        if (stop) {
          expect(hasNativeChatStagedFiles(scope)).toBe(false)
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
        captured.release()
        const draft = readNativeChatComposerDraft(scope)
        expect(draft.text).toBe(text)
        expect(pickedAudioFiles(draft.document, draft.text).picked).toEqual(pickedAudio)
        for (const { path } of pickedAudio) {
          expect(isNativeChatStagedFileInScope(scope, path)).toBe(true)
        }
        const again = captureComposerFiles(
          scope,
          draft.document,
          { text: draft.text },
          session,
          true
        )!
        const resent = await again.prepare({ text: draft.text }, () => true)
        expect(resent.text).toBe('@/client/a.wav then @/host/a.wav and @"/host/语 音.mp3"')
        expect(resent.audioRefs?.map((ref) => ref.path)).toEqual(['/host/a.wav', '/host/语 音.mp3'])
        again.release()
      } finally {
        if (sourceScope !== scope) {
          releaseNativeChatStagedFiles(sourceScope)
        }
        releaseNativeChatStagedFiles(scope)
        resetStructuredAgentSessionSendsForTests()
      }
    }
  })

  it('retains only the selected occurrence when a pending upload returns before commit', async () => {
    const path = '/client/clip.wav'
    const text = '@/client/clip.wav and @/client/clip.wav'
    const prefix = '@/client/clip.wav and '
    const session = { sessionId: 'pending-audio', runtimeEnvironmentId: 'env-1' }
    const key = structuredAgentSessionDraftScopeKey(session.sessionId)
    const doc = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: prefix },
            {
              type: FILE_REFERENCE_NODE,
              attrs: { token: '@/client/clip.wav', path, pickedFile: true }
            }
          ]
        }
      ]
    }
    const pending = deferred<AgentSessionAttachmentPathUploadResult>()
    upload.mockReturnValueOnce(pending.promise)
    stageNativeChatDraftFile(key, path)
    await startNativeChatStagedUploads(key, OWNER, [path])
    const selected = captureComposerFiles(key, doc, { text }, session, true)!
    try {
      const sent = sendStructuredAgentSessionMessage({
        sessionId: session.sessionId,
        target: { kind: 'environment', environmentId: 'env-1' },
        text,
        prepareAttachments: selected.prepare
      })!
      reconcileNativeChatStagedDraft(key, { text: '', images: [] })
      dismissStructuredAgentSessionPendingSend(sent.clientMessageId)
      expect(await sent.outcome).toBe('returned')
      selected.release()
      const draft = readNativeChatComposerDraft(key)
      const { picked } = pickedAudioFiles(draft.document, draft.text)
      expect(picked.map((span) => span.start)).toEqual([prefix.length])
      expect(isNativeChatStagedFileInScope(key, path)).toBe(true)
    } finally {
      pending.reject(new Error('Aborted'))
      updateNativeChatComposerDraft(key, { text: '', images: [], document: undefined }, 'immediate')
      releaseNativeChatStagedFiles(key)
      resetStructuredAgentSessionSendsForTests()
    }
  })

  it('uploads a file whose reference had text typed against it or came back with undo', async () => {
    upload.mockImplementation(async ({ paths }) => ({
      uploaded: paths.map((sourcePath) => ({ sourcePath, path: `/host${sourcePath}` })),
      skipped: [],
      failed: []
    }))
    const path = '/tmp/a.txt'
    addNativeChatPendingAttachment(scope, { id: 'file-1', path: '', pending: true })
    settleNativeChatPendingAttachmentReferences(scope, [{ id: 'file-1', path }], undefined, true)
    stageNativeChatDraftFile(scope, path)
    const reference = readNativeChatComposerDraft(scope).text.trim()
    const write = (text: string): void => updateNativeChatComposerDraft(scope, { text }, 'deferred')
    const send = async (text: string): Promise<string> => {
      const captured = captureNativeChatStagedInput(scope, { text })
      const target = { sessionId: 'session-1', runtimeEnvironmentId: 'env-1' }
      const sent = await captured.prepare({ text }, target)
      captured.release()
      return sent.text
    }

    write(`${reference} and`)
    write(`${reference}and`)
    expect(await send(`${reference}and`)).toBe('@"/host/tmp/a.txt"and')
    write(`${reference} and`)
    expect(await send(`${reference} and`)).toBe('@/host/tmp/a.txt and')

    write('gone')
    expect(isNativeChatStagedFileInScope(scope, path)).toBe(false)
    restoreUndoneNativeChatStagedFiles(scope, { text: reference })
    write(reference)
    expect(await send(reference)).toBe('@/host/tmp/a.txt')

    // Only undo brings a removed file back: the same path typed again can be the host's own file.
    write('gone')
    write(reference)
    expect(isNativeChatStagedFileInScope(scope, path)).toBe(false)
    write('')
  })

  it('uploads a file attached together with a picture that follows it', async () => {
    upload.mockImplementation(async ({ paths }) => ({
      uploaded: paths.map((sourcePath) => ({ sourcePath, path: `/host${sourcePath}` })),
      skipped: [],
      failed: []
    }))
    const chat = 'agent-session:session-1'
    const image = { id: 'image-1', path: '/tmp/shot.png' }
    await attachNativeChatLocalAttachmentPaths({
      reserved: [
        { chipId: 'file-1', path: '/tmp/notes.txt' },
        { chipId: image.id, path: image.path }
      ],
      owner: OWNER,
      draftScopeKey: chat,
      chips: {
        begin: () => null,
        drop: () => true,
        // The editor writes the file's reference to the draft later than the picture.
        attachReferences: () => true,
        resolve: () => {
          updateNativeChatComposerDraft(chat, { images: [image] }, 'deferred')
          return true
        }
      },
      claimedPaths: new Set(),
      isAbandoned: () => false,
      ownerStillCurrent: () => true,
      attachResolvedPaths: (_paths, _connectionId, options) => {
        options?.operation?.apply(() => {})
      },
      setNotice: vi.fn()
    })
    const input = { text: '@/tmp/notes.txt', attachments: [{ path: image.path }] }
    updateNativeChatComposerDraft(chat, { text: input.text }, 'deferred')
    const captured = captureNativeChatStagedInput(chat, input)
    const sent = await captured.prepare(input, {
      sessionId: 'session-1',
      runtimeEnvironmentId: 'env-1'
    })
    captured.release()
    expect(sent).toEqual({
      text: '@/host/tmp/notes.txt',
      attachments: [{ path: '/host/tmp/shot.png' }]
    })
    updateNativeChatComposerDraft(chat, { text: '', images: [] }, 'deferred')
  })

  it('stages restored files under the moved scope when the draft moves during restore resolution', async () => {
    const movedScope = 'draft:moved-session'
    const statGate = deferred<{ isDirectory: boolean; size: number }>()
    const origStat = window.api.fs.stat
    window.api.fs.stat = vi.fn().mockReturnValueOnce(statGate.promise)
    upload.mockImplementation(async ({ paths }) => ({
      uploaded: paths.map((sourcePath) => ({
        sourcePath,
        path: `/host/agent-session-attachments/u/${sourcePath.split('/').pop()}`
      })),
      skipped: [],
      failed: []
    }))
    try {
      stageNativeChatDraftFile(scope, '/tmp/live.txt')
      noteRestoredNativeChatDraft(scope, {
        text: '',
        images: [{ id: 'restored-1', path: '/tmp/restored.png' }]
      })
      const captured = captureNativeChatStagedInput(scope, {
        text: '@/tmp/live.txt',
        attachments: [{ path: '/tmp/restored.png' }]
      })
      const preparePromise = captured.prepare(
        { text: '@/tmp/live.txt', attachments: [{ path: '/tmp/restored.png' }] },
        { sessionId: 'session-1', runtimeEnvironmentId: 'env-1' }
      )
      moveNativeChatStagedFiles(scope, movedScope)
      statGate.resolve({ isDirectory: false, size: 128 })
      const result = await preparePromise
      expect(result.attachments).toEqual([
        { path: '/host/agent-session-attachments/u/restored.png' }
      ])
      expect(isNativeChatStagedFileInScope(movedScope, '/tmp/restored.png')).toBe(true)
      expect(isNativeChatStagedFileInScope(scope, '/tmp/restored.png')).toBe(false)
      captured.release()
      releaseNativeChatStagedFiles(movedScope)
    } finally {
      window.api.fs.stat = origStat
    }
  })
})

it('keeps the selected file separate from matching paths in agent labels and routing notes', () => {
  const path = '/client/a.wav'
  const token = '@/client/a.wav'
  const file = { type: FILE_REFERENCE_NODE, attrs: { token, path, pickedFile: true } }
  const attrs = { label: 'see @/client/a.wav here', address: 'term_abc', hostKey: 'local' }
  const agent = { type: 'nativeChatAgentReference', attrs }
  for (const first of [true, false]) {
    const [left, right] = first ? [file, agent] : [agent, file]
    const label = agentReferenceToken(attrs)
    for (const gap of [' ', '\n\n']) {
      const content =
        gap === ' '
          ? [{ type: 'paragraph', content: [left, { type: 'text', text: gap }, right] }]
          : [
              { type: 'paragraph', content: [left] },
              { type: 'paragraph' },
              { type: 'paragraph', content: [right] }
            ]
      const document = { type: 'doc', content }
      const raw = first ? `${token}${gap}${label}` : `${label}${gap}${token}`
      const text = serializeNativeChatAgentReferences(raw, document)
      expect(pickedAudioFiles(document, text).picked.map((span) => span.start)).toEqual([
        first ? 0 : 24 + gap.length
      ])
      expect(pickedAudioFiles(document, `${text} extra`).picked).toEqual([])
    }
  }
})

it('keeps the picked occurrence when repeated agent labels are escaped and disambiguated', () => {
  const path = '/client/[短 录音].mp3'
  const token = '@"/client/[短 录音].mp3"'
  const attrs = { label: `see ${token}`, address: 'term_a', hostKey: 'local' }
  const other = { ...attrs, address: 'term_b' }
  const agent = { type: 'nativeChatAgentReference', attrs }
  const typed = { type: 'text', text: ` ${token} ` }
  const file = { type: FILE_REFERENCE_NODE, attrs: { token, path, pickedFile: true } }
  const content = [
    agent,
    typed,
    file,
    typed,
    { ...agent, attrs: other },
    { type: 'text', text: ' ' },
    agent
  ]
  const document = { type: 'doc', content: [{ type: 'paragraph', content }] }
  const label = agentReferenceToken(attrs)
  const raw = `${label}${typed.text}${token}${typed.text}${agentReferenceToken(other)} ${label}`
  const text = serializeNativeChatAgentReferences(raw, document)
  const prefix = String.raw`@see @\"/client/\[短 录音\].mp3\" (1)${typed.text}`
  expect(pickedAudioFiles(document, text).picked.map((span) => span.start)).toEqual([prefix.length])
})
