import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { ZcodeAppServerConnection } from '../../app-server/zcode-app-server-connection-types'
import { ZcodeStructuredOptions } from '../options/zcode-structured-options'
import { createZcodeStructuredLane } from '../timeline/zcode-structured-lane'
import { dispatchZcodeTurn } from './zcode-structured-turn-dispatch'

const JPEG_BYTES = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01
])

const V4_REPLIES: Record<string, unknown> = {
  'session/setMode': {
    session: { sessionId: 'sess_mime', mode: 'build' },
    settings: { permission: { mode: 'build' }, mode: { current: 'build' } }
  },
  'v4/attachment/begin': { uploadId: 'u1', state: 'staging', nextChunkIndex: 0 },
  'v4/attachment/chunk': { uploadId: 'u1', nextChunkIndex: 1 },
  'v4/attachment/commit': { ref: 'zcode-artifact://sess_mime/att-1' },
  'v4/command': { status: 'accepted' }
}

function sendV4(workspacePath: string, blocks: AgentJournalMessageItem['blocks']) {
  const calls: { method: string; params: unknown }[] = []
  const connection: ZcodeAppServerConnection = {
    pid: 1234,
    closed: false,
    spawned: Promise.resolve(),
    stderrTail: () => '',
    request: async <T = unknown>(method: string, params?: unknown) => {
      calls.push({ method, params })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double returns JSON-RPC reply matching each caller's generic T
      return (V4_REPLIES[method] ?? {}) as T
    },
    notify: () => {},
    respond: () => {},
    respondWithError: () => {},
    close: async () => true,
    forceClose: async () => true
  }
  const options = new ZcodeStructuredOptions()
  options.adoptSnapshot({ settings: { permission: { mode: 'build', planEnabled: true } } })
  const lane = createZcodeStructuredLane({
    sink: { tryAppendTransition: () => ({ accepted: true }) },
    sessionId: 'orca-sess',
    generation: 'gen-1',
    providerSessionId: 'sess_mime',
    onChildWorkEvidence: () => {}
  })
  const outcome = dispatchZcodeTurn({
    connection,
    providerSessionId: 'sess_mime',
    workspacePath,
    options,
    lane,
    dispatch: {
      sessionId: 'orca-sess',
      fence: 1,
      clientMessageId: 'mime-1',
      body: { kind: 'message', role: 'user', blocks },
      executionOptions: { interactionMode: 'default' }
    }
  })
  return { calls, outcome }
}

it('sniffs ZCode image signatures for local and inline attachments', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-zcode-mime-'))
  try {
    const misnamedPath = join(dir, 'misnamed.png')
    const svgPath = join(dir, 'icon.svg')
    const jpegBase64 = JPEG_BYTES.toString('base64')
    writeFileSync(misnamedPath, JPEG_BYTES)
    writeFileSync(svgPath, '<svg xmlns="http://www.w3.org/2000/svg"></svg>')

    const sent = sendV4(dir, [
      { type: 'image-ref', alt: 'misnamed.png', path: misnamedPath },
      { type: 'image-ref', alt: 'inline.png', url: `data:image/png;base64,${jpegBase64}` },
      { type: 'image-ref', alt: 'icon.svg', path: svgPath }
    ])
    expect(await sent.outcome).toEqual({ state: 'admitted' })
    expect(sent.calls.find((c) => c.method === 'v4/attachment/begin')?.params).toMatchObject({
      fileName: 'inline.png',
      mime: 'image/jpeg'
    })
    expect(sent.calls.find((c) => c.method === 'v4/command')?.params).toMatchObject({
      payload: {
        attachments: [
          { ref: misnamedPath, mime: 'image/jpeg' },
          { ref: 'zcode-artifact://sess_mime/att-1', mime: 'image/jpeg' },
          { ref: svgPath, mime: 'image/svg+xml' }
        ]
      }
    })

    const rejected = sendV4(dir, [
      { type: 'image-ref', alt: 'bad.txt', url: `data:text/plain;base64,${jpegBase64}` }
    ])
    expect((await rejected.outcome).state).toBe('rejected')
    expect(rejected.calls.map((c) => c.method)).toEqual(['session/setMode'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
