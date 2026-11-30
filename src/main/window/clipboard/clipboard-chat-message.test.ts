import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { AgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store'
import { writeChatMessageToClipboard } from './clipboard-chat-message'

it('refuses a stored upload directory redirected outside the chat store before publishing files', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-clipboard-store-'))
  try {
    const root = join(dir, 'agent-session-attachments')
    const outside = join(dir, 'outside')
    await mkdir(root)
    await mkdir(outside)
    await writeFile(join(outside, 'notes.txt'), 'outside the attachment store')
    const upload = join(root, '00000000-0000-4000-8000-000000000001')
    await symlink(outside, upload, process.platform === 'win32' ? 'junction' : 'dir')
    const store = new AgentSessionAttachmentStore(root, { hasSession: () => true })
    await expect(
      writeChatMessageToClipboard('Review', [join(upload, 'notes.txt')], async () => store)
    ).rejects.toThrow('Chat attachment unavailable')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
