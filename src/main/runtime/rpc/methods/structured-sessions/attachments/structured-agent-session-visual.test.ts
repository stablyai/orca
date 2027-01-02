import { agentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { collectNativeChatVisualFiles } from '#shared/native-chat/visuals/native-chat-visual-directive'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { nativeChatScratchFolderFor } from '../../../../../native-chat/conversation-files/native-chat-scratch-folder'
import { copyNativeChatScratchFolder } from '../../../../../native-chat/conversation-files/native-chat-scratch-folder-copy'
import { nativeChatVisualRevision } from '../../../../../native-chat/conversation-files/native-chat-visual-file-read'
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

describe('agentSession.readVisual', () => {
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
      writeFile(join(parentDir, 'shot.png'), PNG),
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
      new Set(['preview.html', 'existing.html', '.secret.html', 'shot.png'])
    )
    expect(await img({ src: 'shots/render.png', sharedCopy: true })).toMatchObject(pngOk)
    expect(await readFile(join(childDir, 'preview.html'), 'utf8')).toBe(html)
    expect(await readFile(join(childDir, 'shots', 'render.png'))).toEqual(PNG)
    const shot = await readFile(join(childDir, 'shot.png'))
    expect(shot).toHaveLength(PNG.length)
    expect(shot.equals(PNG)).toBe(true)
    expect(await doc('fork-child', 'shot.png', share)).toMatchObject({
      ok: true,
      html: expect.stringContaining('<img src="shot.png"')
    })
    expect(await readFile(join(childDir, 'existing.html'), 'utf8')).toBe('keep-me')
    for (const absent of ['after-fork.html', '.secret.html', 'linked.png']) {
      await expect(readFile(join(childDir, absent))).rejects.toThrow()
    }
  })

  it.each([
    { visuals: 2, files: 256, bytes: 1024 },
    { visuals: 64, files: 2, bytes: 1024 }
  ])(
    'copies the most recently shown visuals into a fork within $visuals/$files',
    async (limits) => {
      const shown = new Set<string>()
      for (const file of ['report.html', 'old.html', 'new.html', 'report.html']) {
        await writeVisual(file, file)
        collectNativeChatVisualFiles(`::orca-visual{file="${file}"}`, shown)
      }
      await copyNativeChatScratchFolder(
        stateDirectory,
        SESSION,
        'fork-child',
        shown,
        undefined,
        limits
      )
      const copied = await readdir(nativeChatScratchFolderFor(stateDirectory, 'fork-child'))
      expect(copied.toSorted()).toEqual(['new.html', 'report.html'])
    }
  )

  it('copies every visual a reply shows before one past its per-message limit', async () => {
    const names = ['nested', '1', '2', '3', '4', '5', '6', '7', '8', 'past-limit']
    for (const name of names) {
      await writeVisual(`${name}.html`, name)
    }
    const [nested, ...topLevel] = names.map((name) => `::orca-visual{file="${name}.html"}`)
    const shown = new Set<string>()
    collectNativeChatVisualFiles(`- item\n  ${nested}\n\n${topLevel.join('\n\n')}`, shown)
    await copyNativeChatScratchFolder(stateDirectory, SESSION, 'fork-child', shown, undefined, {
      visuals: 64,
      files: 8,
      bytes: 1024
    })
    const copied = await readdir(nativeChatScratchFolderFor(stateDirectory, 'fork-child'))
    expect(copied.toSorted()).toEqual([
      '1.html',
      '2.html',
      '3.html',
      '4.html',
      '5.html',
      '6.html',
      '7.html',
      '8.html'
    ])
  })
})
