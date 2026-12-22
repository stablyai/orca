import { mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { parseAgentSessionAttachmentStorePath } from '../../native-chat/agent-session-attachments/agent-session-attachment-references'
import { AgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import { storeLocalChatImage } from './local-chat-image'

it('keeps a claimable chat image after the source application deletes its temporary file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-image-'))
  try {
    const source = join(dir, '截图.png')
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64'
    )
    await writeFile(source, png)
    testState.dir = dir
    const store = createStore()
    const attachments = new AgentSessionAttachmentStore(join(dir, 'agent-session-attachments'), {
      hasSession: () => true
    })
    const saved = await storeLocalChatImage(
      source,
      store,
      async () => attachments,
      new AbortController().signal
    )
    await unlink(source)

    expect(parseAgentSessionAttachmentStorePath(attachments.rootDir, saved)?.name).toBe('截图.png')
    const savedBytes = await readFile(saved)
    expect(savedBytes).toHaveLength(png.length)
    expect(savedBytes.equals(png)).toBe(true)
  } finally {
    await closeTestStores()
    await rm(dir, { recursive: true, force: true })
  }
})
