import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store'
import { writeChatMessageToClipboard } from './clipboard-chat-message'

const electronClipboard = vi.hoisted(() => ({ write: vi.fn(), writeText: vi.fn() }))

vi.mock('electron', () => ({
  app: { isPackaged: false },
  clipboard: electronClipboard,
  ClipboardItem: class {}
}))
vi.mock('../../startup/linux-display/current-linux-wayland-session', () => ({
  isCurrentLinuxWaylandSession: () => false
}))

const UPLOAD_ID = '00000000-0000-4000-8000-000000000001'

afterEach(() => {
  vi.resetAllMocks()
})

async function withStoredFile(
  run: (store: AgentSessionAttachmentStore, filePath: string) => Promise<void>
): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-clipboard-store-'))
  try {
    const root = join(dir, 'agent-session-attachments')
    await mkdir(join(root, UPLOAD_ID), { recursive: true })
    const filePath = join(root, UPLOAD_ID, 'notes.txt')
    await writeFile(filePath, 'stored notes')
    await run(new AgentSessionAttachmentStore(root, { hasSession: () => true }), filePath)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

it('refuses a stored upload directory redirected outside the chat store before publishing files', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-clipboard-store-'))
  try {
    const root = join(dir, 'agent-session-attachments')
    const outside = join(dir, 'outside')
    await mkdir(root)
    await mkdir(outside)
    await writeFile(join(outside, 'notes.txt'), 'outside the attachment store')
    const upload = join(root, UPLOAD_ID)
    await symlink(outside, upload, process.platform === 'win32' ? 'junction' : 'dir')
    const store = new AgentSessionAttachmentStore(root, { hasSession: () => true })
    await expect(
      writeChatMessageToClipboard('', [join(upload, 'notes.txt')], async () => store)
    ).rejects.toThrow('Chat attachment unavailable')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('copies the caption as plain text when a message has more attachments than a copy admits', async () => {
  const paths = Array.from({ length: 257 }, (_, i) => join(tmpdir(), `missing-${i}.png`))
  await writeChatMessageToClipboard('Review', paths, undefined)
  expect(electronClipboard.writeText).toHaveBeenCalledWith('Review')
  expect(electronClipboard.write).not.toHaveBeenCalled()
})

it('reports a plain-text caption write that fails', async () => {
  electronClipboard.writeText.mockRejectedValueOnce(new Error('Clipboard denied'))
  await expect(
    writeChatMessageToClipboard('Review', [join(tmpdir(), 'missing.png')], undefined)
  ).rejects.toThrow('Clipboard denied')
})

it('falls back to the plain caption when the files cannot be published', async () => {
  electronClipboard.write.mockRejectedValueOnce(new Error('Clipboard denied'))
  await withStoredFile(async (store, filePath) => {
    await writeChatMessageToClipboard('Review', [filePath], async () => store)
  })
  expect(electronClipboard.writeText).toHaveBeenCalledWith('Review')
})

it('reports a failed file publish without a caption and writes nothing else', async () => {
  electronClipboard.write.mockRejectedValueOnce(new Error('Clipboard denied'))
  await withStoredFile(async (store, filePath) => {
    await expect(writeChatMessageToClipboard('', [filePath], async () => store)).rejects.toThrow(
      'Clipboard denied'
    )
  })
  expect(electronClipboard.writeText).not.toHaveBeenCalled()
})
