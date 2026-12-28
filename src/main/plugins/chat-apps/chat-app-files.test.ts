import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ChatIncoming, ChatSendResult } from '#shared/plugins/workers/plugin-chat-protocol'
import type { AgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import type { PluginChatConnection } from '../workers/parent-process/plugin-worker-chat-connections'
import { saveChatAppFiles } from './chat-app-files'

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
type Download = Parameters<PluginChatConnection['download']>[0]

let folder: string
let asked: Download[]

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'orca-chat-files-test-'))
  asked = []
  const storeFile = async (name: string, bytes: Uint8Array) => {
    writeFileSync(join(folder, name), bytes)
    return join(folder, name)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only this is used of the store.
  setAgentSessionAttachmentStore({ storeFile } as unknown as AgentSessionAttachmentStore)
})
afterEach(() => {
  setAgentSessionAttachmentStore(null)
  rmSync(folder, { recursive: true, force: true })
})

/** `brings`: what the plugin does for each file. */
function save(brings: Record<string, (path: string) => ChatSendResult>, noAccess?: true) {
  const download = async (file: Download) => {
    asked.push(file)
    return brings[file.id]!(file.path)
  }
  const message: ChatIncoming = {
    id: 'm2',
    chat: { id: 'room', kind: 'group' },
    thread: 't1',
    sender: { id: 'maya' },
    text: 'what is this?',
    addressed: 'me',
    files: Object.keys(brings)
      .filter((id) => id !== 'quoted')
      .map((id) => ({ id, name: `${id}.dat` }))
  }
  const quoted = { id: 'm1', files: [{ id: 'quoted', name: 'quoted.png' }], noAccess }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only this is used of the connection.
  const live = { can: ['download'], download } as unknown as PluginChatConnection
  const options = { agent: 'codex', ensureChat: async () => undefined }
  return saveChatAppFiles(live, message, quoted, options)
}
const brought = (bytes: Buffer) => (path: string) => {
  writeFileSync(path, bytes)
  return { kind: 'done' } as const
}

it('brings each file from the message it came with, and leaves no copy behind', async () => {
  const saved = await save({ report: brought(Buffer.from('two')), quoted: brought(PNG) })
  expect(asked.map(({ id, at }) => [id, at.message, at.thread])).toEqual([
    ['report', 'm2', 't1'],
    ['quoted', 'm1', 't1']
  ])
  expect(saved.own).toEqual([expect.stringContaining(join(folder, 'report.dat'))])
  expect(saved.quoted).toEqual([expect.stringContaining('[image: quoted.png')])
  expect(saved.images).toEqual([join(folder, 'quoted.png')])
  expect(readFileSync(join(folder, 'report.dat'), 'utf8')).toBe('two')
  expect(asked.filter(({ path }) => existsSync(dirname(path)))).toEqual([])
})

it('gives the assistant no file that is not whole or too big, and says so in the chat', async () => {
  const saved = await save({
    big: (path) => {
      writeFileSync(path, Buffer.alloc(20 * 1024 * 1024 + 1))
      return { kind: 'done' }
    },
    half: (path) => {
      writeFileSync(path, 'half')
      return { kind: 'unknown' }
    },
    dead: () => ({ kind: 'never', why: 'expired' }),
    quoted: () => ({ kind: 'never', why: 'too-long' })
  })
  expect(readdirSync(folder)).toEqual([])
  expect(saved.own).toEqual([
    expect.stringContaining('over the 20 MB limit'),
    expect.stringContaining('could not be downloaded'),
    expect.stringContaining('could not be downloaded')
  ])
  expect(saved.quoted).toEqual([expect.stringContaining('over the 20 MB limit')])
  expect(saved.notice).toContain('half.dat')
})

// Else whoever may not ask could hand something to the assistant through somebody who may.
it('does not fetch the quoted file of somebody who may not ask', async () => {
  const quoted = vi.fn(brought(PNG))
  const saved = await save({ quoted }, true)
  expect(quoted).not.toHaveBeenCalled()
  expect(saved).toMatchObject({ images: [], quoted: [expect.stringContaining('may not ask')] })
})
