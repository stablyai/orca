import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { makeTestBot } from '../../../../../bots/bot.test-fixture'
import { AgentSessionAttachmentStore } from '../../../../../native-chat/agent-session-attachments/agent-session-attachment-store'
import {
  agentSessionAttachmentReferences,
  agentSessionAttachmentStoreRoot
} from '../../../../../native-chat/agent-session-attachments/agent-session-attachment-references'
import { setAgentSessionAttachmentStore } from '../../../../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { withItemMailFiles } from './bot-item-mail-files'

const folders: string[] = []
afterEach(() => {
  setAgentSessionAttachmentStore(null)
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true })
  }
})

it('waits for all local copies before cleaning up after one copy fails', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'orca-send-file-copy-failure-'))
  folders.push(folder)
  const image = join(folder, 'proof.png')
  const document = join(folder, 'notes.txt')
  writeFileSync(image, 'image')
  writeFileSync(document, 'document')
  const rootDir = agentSessionAttachmentStoreRoot(folder)
  let imageStarted!: () => void
  let fileFailed!: () => void
  let finishImage!: () => void
  const imageCopyStarted = new Promise<void>((resolve) => (imageStarted = resolve))
  const fileCopyFailed = new Promise<void>((resolve) => (fileFailed = resolve))
  const stored = join(rootDir, '00000000-0000-4000-8000-000000000001', 'proof.png')
  const discarded: string[] = []
  const store = {
    rootDir,
    isUploadInFlight: () => false,
    storeWith: async (name: string) => {
      if (name === 'notes.txt') {
        fileFailed()
        throw new Error('copy failed')
      }
      imageStarted()
      await new Promise<void>((resolve) => (finishImage = resolve))
      return stored
    },
    discardCommittedUpload: async (path: string) => {
      discarded.push(path)
    }
  } as unknown as AgentSessionAttachmentStore
  setAgentSessionAttachmentStore(store)
  const runtime = {
    bots: { list: () => [makeTestBot({ id: 'docs', name: 'Docs' })] },
    ensureStructuredAgentSessionHost: async () => {}
  } as unknown as OrcaRuntimeService
  let settled = false
  const admission = withItemMailFiles(
    runtime,
    { to: 'bot:Docs', params: { files: [image, document] } },
    undefined,
    'room-session'
  ).finally(() => {
    settled = true
  })
  void admission.catch(() => {})

  await Promise.all([imageCopyStarted, fileCopyFailed])
  await Promise.resolve()
  expect(settled).toBe(false)
  finishImage()
  await expect(admission).rejects.toThrow('copy failed')
  expect(discarded).toEqual([stored])
})

it('releases this send’s new file claim and copy when admission is discarded', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'orca-send-file-discard-'))
  folders.push(folder)
  const source = join(folder, 'proof.txt')
  writeFileSync(source, 'attachment')
  const store = new AgentSessionAttachmentStore(agentSessionAttachmentStoreRoot(folder), {
    hasSession: () => true
  })
  const released: { sessionId: string; uploadIds: readonly string[] }[] = []
  const claimed: string[][] = []
  const release = async (sessionId: string, uploadIds: readonly string[]) => {
    released.push({ sessionId, uploadIds })
  }
  setAgentSessionAttachmentStore(
    store,
    async (_sessionId, body) => {
      const ids = [...agentSessionAttachmentReferences(store.rootDir, body)]
      claimed.push(ids)
      return ids
    },
    release
  )
  const runtime = {
    bots: { list: () => [makeTestBot({ id: 'docs', name: 'Docs' })] },
    ensureStructuredAgentSessionHost: async () => {}
  } as unknown as OrcaRuntimeService

  const admitted = await withItemMailFiles(
    runtime,
    { to: 'bot:Docs', params: { files: [source] } },
    undefined,
    'room-session'
  )
  expect(claimed).toHaveLength(1)
  expect(claimed[0]).toHaveLength(1)
  await admitted.discard()

  expect(released).toHaveLength(1)
  expect(released[0]?.sessionId).toBe('room-session')
  expect(released[0]?.uploadIds).toHaveLength(1)
  expect(readdirSync(store.rootDir)).toEqual([])
})
