import { mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { admitBotItemCommentAttachments } from '../../bots/bot-item-comment-attachments'
import { agentSessionAttachmentStoreRoot } from '../../native-chat/agent-session-attachments/agent-session-attachment-references'
import { AgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store'
import { copyImageToChatStore } from './chat-store-image-copy'

let dir = ''
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

it('keeps an attached image sendable after its temporary source is deleted', async () => {
  dir = await mkdtemp(join(tmpdir(), 'orca-chat-store-image-'))
  const store = new AgentSessionAttachmentStore(agentSessionAttachmentStoreRoot(dir), {
    hasSession: () => true
  })
  // A tool's cache that keeps only its newest file.
  const source = join(dir, 'mac_1.png')
  await writeFile(source, 'png bytes')

  const attached = await copyImageToChatStore(source, {
    authorizeUserNamedFile: async (path) => path,
    localChatAttachmentStore: async () => store
  })
  await rm(source)

  expect(await readFile(attached!, 'utf8')).toBe('png bytes')
  const sent = await admitBotItemCommentAttachments(
    {
      store,
      local: true,
      claim: async () => {},
      chat: async () => ({ sessionId: 'chat', title: null })
    },
    'See the screenshot',
    [attached!]
  )
  expect(sent.images).toEqual([{ path: attached, name: 'mac_1.png', bytes: 9 }])
})

it('copies nothing the window could not read itself', async () => {
  dir = await mkdtemp(join(tmpdir(), 'orca-chat-store-image-'))
  const root = agentSessionAttachmentStoreRoot(dir)
  const store = new AgentSessionAttachmentStore(root, { hasSession: () => true })
  const source = join(dir, 'secret.png')
  await writeFile(source, 'png bytes')
  const localChatAttachmentStore = vi.fn(async () => store)
  const refused = async (): Promise<string> => {
    throw new Error('Access denied')
  }

  await expect(
    copyImageToChatStore(source, { authorizeUserNamedFile: refused, localChatAttachmentStore })
  ).rejects.toThrow('Access denied')
  // No authorizer wired: refused too, never copied unchecked.
  await expect(copyImageToChatStore(source, { localChatAttachmentStore })).rejects.toThrow(
    'Access denied'
  )
  expect(localChatAttachmentStore).not.toHaveBeenCalled()
  expect(await readdir(root).catch(() => [])).toEqual([])
})

it('sends an image linked to a store upload with no image name as an image under the selected name', async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'orca-chat-store-image-')))
  const store = new AgentSessionAttachmentStore(agentSessionAttachmentStoreRoot(dir), {
    hasSession: () => true
  })
  // An upload stored with no image name, such as a pasted `blob`.
  const upload = await store.storeWith('blob', (part) => writeFile(part, 'png bytes'))
  const selected = join(dir, 'screenshot.png')
  await symlink(upload, selected)

  const attached = await copyImageToChatStore(selected, {
    // Authorization resolves the link to its target, as the window's own read does.
    authorizeUserNamedFile: (path) => realpath(path),
    localChatAttachmentStore: async () => store
  })

  expect(attached).not.toBe(upload)
  expect(basename(attached!)).toBe('screenshot.png')
  const sent = await admitBotItemCommentAttachments(
    {
      store,
      local: true,
      claim: async () => {},
      chat: async () => ({ sessionId: 'chat', title: null })
    },
    'See the screenshot',
    [attached!]
  )
  expect(sent.images).toEqual([{ path: attached, name: 'screenshot.png', bytes: 9 }])
})
