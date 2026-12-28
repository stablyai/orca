import { agentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { link, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { nativeChatScratchFolderFor } from '../../../../../native-chat/conversation-files/native-chat-scratch-folder'
import { copyNativeChatScratchFolder } from '../../../../../native-chat/conversation-files/native-chat-scratch-folder-copy'
import {
  nativeChatVisualRevision,
  readNativeChatVisualFile
} from '../../../../../native-chat/conversation-files/native-chat-visual-file-read'
import { Store } from '../../../../../persistence/loading-store/store'
import {
  closeTestStores,
  createSqliteTestStore
} from '../../../../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../../../orca-runtime'
import { RpcDispatcher } from '../../../dispatcher'
import { FILE_METHODS } from '../../files/files'
import { STRUCTURED_AGENT_SESSION_VISUAL_METHODS } from './structured-agent-session-visual'
import {
  call as callStructured,
  clearStructuredHostStub,
  hostStub
} from '../protocol/structured-agent-session-rpc.test-fixture'

import {
  SESSION,
  STRUCTURED_CLIENT
} from '../protocol/structured-agent-session-rpc-client.test-fixture'

type CallClient = Parameters<typeof callStructured>[2]

function call(method: string, params: unknown, client: CallClient) {
  return callStructured(method, params, client, {}, STRUCTURED_AGENT_SESSION_VISUAL_METHODS)
}

let stateDirectory: string
vi.mock('../../../../../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => stateDirectory
}))
let records: Map<string, AgentSessionRecord>

beforeEach(async () => {
  stateDirectory = await mkdtemp(join(tmpdir(), 'orca-visual-rpc-'))
  records = new Map([
    [SESSION, agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: SESSION }))]
  ])
  setStructuredAgentSessionHost(
    Object.assign(hostStub(), {
      deps: {
        store: {
          getConversation: (id: string) => {
            const found = records.get(id)
            return found ? agentSessionConversationView(found) : null
          }
        }
      }
    })
  )
})

afterEach(async () => {
  clearStructuredHostStub()
  await closeTestStores()
  await rm(stateDirectory, { recursive: true, force: true, maxRetries: 3 })
})

async function writeVisual(name: string, html: string): Promise<void> {
  const folder = nativeChatScratchFolderFor(stateDirectory, SESSION)
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, name), html)
}

function silence(size = 64): Buffer {
  const bytes = Buffer.alloc(size)
  bytes.write('RIFF')
  bytes.writeUInt32LE(size - 8, 4)
  bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16)
  bytes.writeUInt16LE(1, 20)
  bytes.writeUInt16LE(1, 22)
  bytes.writeUInt32LE(8000, 24)
  bytes.writeUInt32LE(16000, 28)
  bytes.writeUInt16LE(2, 32)
  bytes.writeUInt16LE(16, 34)
  bytes.write('data', 36)
  bytes.writeUInt32LE(size - 44, 40)
  return bytes
}

describe('agentSession.readVisual', () => {
  it('sends scratch audio only to the local desktop frame and revalidates a replaced take', async () => {
    const html = '<audio controls src="take.wav"></audio>'
    await writeVisual('card.html', html)
    const path = join(nativeChatScratchFolderFor(stateDirectory, SESSION), 'take.wav')
    await writeFile(path, silence())
    const desktop = { ...STRUCTURED_CLIENT, caller: { kind: 'desktop' as const } }
    const params = { sessionId: SESSION, file: 'card.html', includeLocalAudio: true }
    const read = (extra = {}, client: CallClient = desktop) =>
      call('agentSession.readVisual', { ...params, ...extra }, client)
    const before = await read()
    expect(before).toMatchObject({
      result: {
        html,
        audio: [{ src: 'take.wav', mimeType: 'audio/wav', base64: silence().toString('base64') }]
      }
    })
    if (
      !before.ok ||
      !before.result ||
      typeof before.result !== 'object' ||
      !('revision' in before.result)
    ) {
      throw new Error('missing visual revision')
    }
    const knownRevision = before.result.revision
    expect(await read({ knownRevision })).toMatchObject({ result: { unchanged: true } })
    await writeFile(path, silence(80))
    expect(await read({ knownRevision })).toMatchObject({
      result: { audio: [{ base64: silence(80).toString('base64') }] }
    })
    records.set('fork-child', {
      ...agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: 'fork-child' })),
      forkedFrom: { sessionId: SESSION, itemId: 'item', childBoundary: { kind: 'start' } }
    })
    for (const reply of [
      await read({ includeLocalAudio: undefined }),
      await read({}, STRUCTURED_CLIENT),
      await read({}, { ...desktop, callerScope: { kind: 'runtime-paired', grants: [] } }),
      await read({ sessionId: 'fork-child' })
    ]) {
      expect(reply).toMatchObject({ result: { html } })
      expect(reply).not.toHaveProperty('result.audio')
    }
  })

  it('rejects indirect paths, aliases, mismatched signatures and markup inside inert text', async () => {
    const folder = nativeChatScratchFolderFor(stateDirectory, SESSION)
    const outside = join(stateDirectory, 'outside.wav')
    const sources = [
      '../outside.wav',
      outside,
      pathToFileURL(outside).href,
      'https://example.org/a.wav',
      '//server/share/a.wav',
      'C:\\take.wav',
      'NUL.wav',
      'take.wav:stream.wav',
      'linked.wav',
      'folder.wav',
      'alias.wav',
      'nested/take.wav',
      'bad.mp3',
      'bad.ogg',
      'bad.m4a',
      'bad.flac',
      'bad.wav',
      'take.aac',
      'take.wav?1',
      'take.wav#id',
      '%2e%2e%2foutside.wav'
    ]
    await writeVisual(
      'card.html',
      `${sources.map((src) => `<audio controls src="${src}"></audio>`).join('')}
       <!-- <audio src="take.wav"> --><script>"<audio src=take.wav>"</script><video src="take.wav"></video>
       <AUDIO controls SRC=声音.WAV></AUDIO><audio controls src="声音.WAV"></audio>`
    )
    await writeFile(outside, silence())
    await link(outside, join(folder, 'alias.wav'))
    await symlink(stateDirectory, join(folder, 'nested'), 'junction')
    await symlink(outside, join(folder, 'linked.wav')).catch((error) => {
      if (error.code !== 'EPERM') {
        throw error
      }
    })
    await mkdir(join(folder, 'folder.wav'))
    for (const name of ['take.wav', 'take.aac', '声音.WAV', 'bad.flac', 'bad.ogg', 'bad.m4a']) {
      await writeFile(join(folder, name), silence())
    }
    await writeFile(join(stateDirectory, 'take.wav'), silence())
    await writeFile(join(folder, 'bad.mp3'), 'ID3 plaintext')
    await writeFile(join(folder, 'bad.wav'), 'RIFF fake WAVE')
    const result = await readNativeChatVisualFile(folder, 'card.html', undefined, true)
    expect(result).toMatchObject({ audio: [{ src: '声音.WAV', mimeType: 'audio/wav' }] })
  })

  it('identifies audio headers and refuses a video track renamed to m4a', async () => {
    const folder = nativeChatScratchFolderFor(stateDirectory, SESSION)
    await writeVisual(
      'card.html',
      `
      <audio controls src="take.mp3"></audio><audio controls src="take.ogg"></audio>
      <audio controls src="take.flac"></audio><audio controls src="take.m4a"></audio>
      <audio controls src="video.m4a"></audio>`
    )
    const mp3 = Buffer.alloc(417)
    mp3.writeUInt32BE(0xfffb9000)
    const flac = Buffer.alloc(48)
    flac.write('fLaC')
    flac.writeUInt32BE(0x80000022, 4)
    flac.writeUInt16BE(0xfff8, 42)
    const ogg = Buffer.alloc(47)
    ogg.write('OggS\0\x02')
    ogg.set([1, 19], 26)
    ogg.write('OpusHead', 28)
    const box = (name: string, body: Buffer) => {
      const header = Buffer.alloc(8)
      header.writeUInt32BE(body.length + 8)
      header.write(name, 4)
      return Buffer.concat([header, body])
    }
    const mp4 = (kind: string) => {
      const handler = box('hdlr', Buffer.concat([Buffer.alloc(8), Buffer.from(kind)]))
      return Buffer.concat([
        box('ftyp', Buffer.from('M4A ')),
        box('moov', box('trak', box('mdia', handler))),
        box('mdat', Buffer.alloc(8))
      ])
    }
    await writeFile(join(folder, 'take.mp3'), mp3)
    await writeFile(join(folder, 'take.ogg'), ogg)
    await writeFile(join(folder, 'take.flac'), flac)
    await writeFile(join(folder, 'take.m4a'), mp4('soun'))
    await writeFile(join(folder, 'video.m4a'), mp4('vide'))
    const result = await readNativeChatVisualFile(folder, 'card.html', undefined, true)
    expect(result).toMatchObject({
      audio: [
        { src: 'take.mp3', mimeType: 'audio/mpeg' },
        { src: 'take.ogg', mimeType: 'audio/ogg' },
        { src: 'take.flac', mimeType: 'audio/flac' },
        { src: 'take.m4a', mimeType: 'audio/mp4' }
      ]
    })
  })

  it('bounds distinct clip reads, accepts the exact byte limits and omits excess bytes', async () => {
    const folder = nativeChatScratchFolderFor(stateDirectory, SESSION)
    const page = (names: string[]) =>
      writeVisual(
        'card.html',
        names.map((name) => `<audio controls src="${name}.wav"></audio>`).join('')
      )
    const read = async () => {
      const result = await readNativeChatVisualFile(folder, 'card.html', undefined, true)
      if (!result.ok || !('html' in result)) {
        throw new Error('card unavailable')
      }
      return result.audio?.map((clip) => clip.src)
    }
    await page(['big', 'a', 'b', 'c', 'd'])
    const limit = 4 * 1024 * 1024
    await writeFile(join(folder, 'big.wav'), silence(limit + 1))
    for (const name of ['a', 'b', 'c']) {
      await writeFile(join(folder, `${name}.wav`), silence(limit))
    }
    await writeFile(join(folder, 'd.wav'), silence())
    expect(await read()).toEqual(['a.wav', 'b.wav', 'c.wav'])
    await page([...Array.from({ length: 12 }, (_, i) => `missing${i}`), 'd'])
    expect(await read()).toEqual([])
  })

  it('serves the folder a visual names as a file root, and nothing outside it', async () => {
    await writeVisual('chart.html', 'a')
    const folder = nativeChatScratchFolderFor(stateDirectory, SESSION)
    // Same suffix but inside the authorized root, so only the selector's exact match refuses it.
    const foreign = nativeChatScratchFolderFor(join(folder, 'nested'), SESSION)
    await Promise.all([mkdir(foreign, { recursive: true }), mkdir(join(stateDirectory, 'out'))])
    await writeFile(join(foreign, 'x.html'), 'x')
    await writeFile(join(stateDirectory, 'out', 'x.html'), 'x')
    await symlink(join(stateDirectory, 'out'), join(folder, 'out'), 'junction')
    const path = join(folder, 'chart.html')
    const visual = { sessionId: SESSION, file: 'chart.html' }
    const readVisual = (params: { knownRevision?: string }) =>
      call('agentSession.readVisual', { ...visual, ...params }, STRUCTURED_CLIENT)
    expect(await readVisual({})).toMatchObject({ result: { html: 'a', path } })
    const knownRevision = nativeChatVisualRevision(Buffer.from('a'))
    expect(await readVisual({ knownRevision })).toMatchObject({ result: { unchanged: true, path } })
    const dataFile = join(stateDirectory, 'db', 'data.json')
    const runtime = new OrcaRuntimeService(createSqliteTestStore(Store, { dataFile }))
    const files = (method: string, worktree: string, relativePath: string, extra = {}) =>
      new RpcDispatcher({ runtime, methods: FILE_METHODS }).dispatch({
        id: 'r',
        authToken: 't',
        method,
        params: { worktree, relativePath, ...extra }
      })
    const root = `path:${folder}`
    const write = { content: 'b', expectedExecutionHostId: 'local' }
    expect(await files('files.write', root, 'chart.html', write)).toMatchObject({ ok: true })
    const read = await files('files.read', root, 'chart.html')
    expect(read).toMatchObject({ result: { content: 'b' } })
    const preview = { entryRelativePath: 'chart.html', implicitRootRelativePath: null }
    const docPreview = { ...preview, authorizedRootRelativePaths: [] }
    const previewed = await files('files.readDocPreview', root, 'chart.html', docPreview)
    expect(previewed).toMatchObject({ result: { content: 'b' } })
    const refusal = { error: { message: 'chat_scratch_not_openable' } }
    expect(await files('files.open', root, 'chart.html')).toMatchObject(refusal)
    expect(await files('files.read', `path:${foreign}`, 'x.html')).toMatchObject({ ok: false })
    expect(await files('files.read', root, 'out/x.html')).toMatchObject({ ok: false })
  })

  it('copies only referenced fork visuals safely and scopes lineage fallback to owner callers', async () => {
    const PNG = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(32, 9)
    ])
    const forkRecord = (sessionId: string, parent: string) => ({
      ...agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId })),
      forkedFrom: { sessionId: parent, itemId: 'item-1', childBoundary: { kind: 'start' as const } }
    })
    records.set('fork-child', forkRecord('fork-child', SESSION))
    records.set('fork-cycle', forkRecord('fork-cycle', 'fork-cycle'))

    const parentDir = nativeChatScratchFolderFor(stateDirectory, SESSION)
    const childDir = nativeChatScratchFolderFor(stateDirectory, 'fork-child')
    const outside = join(stateDirectory, 'outside.png')
    const html = '<img src="shots/render.png"><img src="linked.png">'
    await mkdir(join(parentDir, 'shots'), { recursive: true })
    await Promise.all([
      writeFile(join(parentDir, 'preview.html'), html),
      writeFile(join(parentDir, 'shots', 'render.png'), PNG),
      writeFile(join(parentDir, '.secret.html'), 'hidden'),
      writeFile(outside, PNG)
    ])
    await symlink(outside, join(parentDir, 'linked.png')).catch(() => {})

    const paired: CallClient = {
      ...STRUCTURED_CLIENT,
      callerScope: { kind: 'runtime-paired', grants: [] }
    }
    const share: CallClient = {
      ...STRUCTURED_CLIENT,
      callerScope: { kind: 'bot-share', botId: 'b1', accountId: 'a1', workspaceTier: true }
    }
    const rpc = async (method: string, params: Record<string, unknown>, client = paired) => {
      const reply = await call(method, params, client)
      return reply.ok ? reply.result : reply
    }
    const img = (params: Record<string, unknown>, client = paired) =>
      rpc('agentSession.readVisualImage', { sessionId: 'fork-child', ...params }, client)
    const doc = (sessionId: string, file: string, client = paired) =>
      rpc('agentSession.readVisual', { sessionId, file }, client)

    const notFound = { ok: false, error: 'not_found' }
    const pngOk = { ok: true, mimeType: 'image/png' }
    expect(await doc('fork-child', 'preview.html')).toMatchObject({ ok: true, html })
    expect(await img({ src: 'shots/render.png' })).toMatchObject(pngOk)
    expect([
      await doc('fork-child', 'preview.html', share),
      await img({ src: 'shots/render.png' }, share),
      await img({ src: 'shots/render.png', sharedCopy: true }),
      await doc('fork-cycle', 'missing.html')
    ]).toEqual([notFound, notFound, notFound, notFound])
    expect(await img({ src: outside, sharedCopy: true })).toEqual({ ok: false, error: 'denied' })

    await mkdir(childDir, { recursive: true })
    await Promise.all([
      writeFile(join(childDir, 'existing.html'), 'keep-me'),
      writeFile(join(parentDir, 'existing.html'), 'do-not-overwrite'),
      writeFile(join(parentDir, 'after-fork.html'), '<img src="linked.png">')
    ])
    await copyNativeChatScratchFolder(
      stateDirectory,
      SESSION,
      'fork-child',
      new Set(['preview.html', 'existing.html', '.secret.html'])
    )
    expect(await img({ src: 'shots/render.png', sharedCopy: true })).toMatchObject(pngOk)
    expect(await readFile(join(childDir, 'preview.html'), 'utf8')).toBe(html)
    expect(await readFile(join(childDir, 'shots', 'render.png'))).toEqual(PNG)
    expect(await readFile(join(childDir, 'existing.html'), 'utf8')).toBe('keep-me')
    for (const absent of ['after-fork.html', '.secret.html', 'linked.png']) {
      await expect(readFile(join(childDir, absent))).rejects.toThrow()
    }
  })
})
