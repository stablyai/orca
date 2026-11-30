import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { expect, it } from 'vitest'
import { AgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store'
import { connectorAskerImages, fetchAskerImages } from './connector-asker-images'

it('stages the original upload for a separate bare Slack mention', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-bare-mention-image-'))
  const original = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x42])
  const uploadRef = 'slack:T1:C1:1.0:1.1'
  const conversation = { source: 'slack', externalId: 'T1:C1:1.0:UBOT' }
  const stale = Buffer.from('stale screenshot')
  const store = new AgentSessionAttachmentStore(dir, { hasSession: () => true })
  const reader = connectorAskerImages({
    read: async ({ ref, fileId }) =>
      ref === uploadRef && fileId === 'FUPLOAD'
        ? {
            ok: true,
            value: {
              ok: true,
              result: {
                download: {
                  name: 'image.png',
                  url: 'https://fixture.invalid/upload',
                  ticket: 'fixture'
                }
              }
            }
          }
        : null,
    fetch: async () => new Response(new Uint8Array(original)),
    store: (name, bytes) => store.storeFile(name, bytes)
  })

  try {
    await writeFile(join(dir, 'image.png'), stale, { flag: 'wx' })
    const images = await fetchAskerImages(
      reader,
      { agent: 'claude', bot: { botId: 'test' } },
      conversation,
      {
        asker: {
          userId: 'U1',
          role: 'owner',
          place: { kind: 'public_channel', id: 'C1' },
          context: [],
          text: '<@UBOT>',
          messageRef: 'slack:T1:C1:1.0:1.2',
          earlierOwn: {
            messages: [
              {
                at: 1,
                text: '',
                messageRef: uploadRef,
                files: [{ id: 'FUPLOAD', name: 'image.png', type: 'IMAGE/PNG' }]
              }
            ]
          }
        }
      },
      new AbortController().signal
    )
    expect(images).toHaveLength(1)
    expect(basename(images[0]!.path)).toBe('image.png')
    expect(await readFile(images[0]!.path)).toEqual(original)
    expect(await readFile(join(dir, 'image.png'))).toEqual(stale)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
