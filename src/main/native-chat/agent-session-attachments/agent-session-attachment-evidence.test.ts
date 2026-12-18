import { link, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, win32 } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  agentSessionAttachmentStoreRoot,
  managedMessageAttachments
} from './agent-session-attachment-references'
import { AgentSessionAttachmentStore } from './agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from './agent-session-attachment-store-registry'
import {
  captureAttachmentEvidence,
  matchesAttachmentEvidence,
  type AttachmentScope
} from './agent-session-attachment-evidence'

let scope: AttachmentScope
let store: AgentSessionAttachmentStore

beforeEach(async () => {
  const stateDirectory = await mkdtemp(join(tmpdir(), 'orca-evidence-'))
  const root = agentSessionAttachmentStoreRoot(stateDirectory)
  await mkdir(root, { recursive: true })
  scope = {
    stateDirectory,
    sessionId: 'chat',
    messageId: 'draft',
    hostId: 'local',
    workspaceId: 'folder:one',
    threadId: 'thread',
    epoch: 'physical',
    contextEpoch: 'public',
    accountContext: 'system'
  }
  store = new AgentSessionAttachmentStore(root, { hasSession: () => true })
  setAgentSessionAttachmentStore(store)
})

afterEach(async () => {
  setAgentSessionAttachmentStore(null)
  await rm(scope.stateDirectory, { recursive: true, force: true })
})

async function upload(sessionId = 'chat') {
  const bytes = Buffer.from('sample-A')
  const callerKey = 'owner'
  const { uploadId } = await store.startUpload({
    callerKey,
    sessionId,
    name: 'sample one.txt',
    byteLength: bytes.length
  })
  await store.appendBytes({ callerKey, uploadId }, 0, bytes)
  return (await store.commitUpload({ callerKey, uploadId })).path
}

function body(path: string): AgentJournalMessageItem {
  return {
    kind: 'message',
    role: 'user',
    blocks: [
      { type: 'text', text: `Read "${path}"` },
      { type: 'image-ref', path }
    ]
  }
}

it('accepts mixed Windows separators only for complete single-leaf upload paths', () => {
  const root = String.raw`C:\Orca Data\agent-session-attachments`
  const id = '00000000-0000-0000-0000-000000000001'
  const name = 'sample one.txt'
  const path = win32.join(root, id, name)
  const expected = { uploadId: id, name, path }
  for (const file of [path, path.replaceAll('\\', '/'), `${root}\\${id}/${name}`]) {
    expect(managedMessageAttachments(root, body(file), 'win32')).toEqual([expected, expected])
  }
  for (const file of [
    `${path}/extra`,
    `${root}/${id}/../${id}/${name}`,
    `${root}/${id}//${name}`,
    `${root}/${id}/.upload.part`
  ]) {
    expect(managedMessageAttachments(root, body(file), 'win32')).toBeNull()
  }
  expect(
    managedMessageAttachments(
      root,
      { kind: 'message', role: 'user', blocks: [{ type: 'image-ref', path: `prefix "${path}"` }] },
      'win32'
    )
  ).toBeNull()
})

it('binds ordered references to bytes, file identity and the original chat without storing paths', async () => {
  const path = await upload()
  const message = body(path)
  const proof = await captureAttachmentEvidence(scope, message)
  expect(proof?.files).toHaveLength(2)
  expect(proof?.files[0]).toEqual(proof?.files[1])
  expect(proof?.files[0]?.size).toBe(8)
  expect(JSON.stringify(proof)).not.toContain('sample')
  expect(JSON.stringify(proof)).not.toContain(scope.stateDirectory)
  expect(await matchesAttachmentEvidence(scope, message, proof)).toBe(true)
  for (const change of [
    { threadId: 'other' },
    { messageId: 'other' },
    { contextEpoch: 'other' },
    { accountContext: 'different' }
  ]) {
    expect(await matchesAttachmentEvidence({ ...scope, ...change }, message, proof)).toBe(false)
  }
  expect(await matchesAttachmentEvidence(scope, message, { ...proof, version: 2 })).toBe(false)
  const replacement = join(scope.stateDirectory, 'replacement')
  await writeFile(replacement, 'sample-A')
  await rename(replacement, path)
  expect(await matchesAttachmentEvidence(scope, message, proof)).toBe(false)
})

it('does not establish a baseline for another chat, a linked file, an ambiguous path or an aborted read', async () => {
  expect(await captureAttachmentEvidence(scope, body(await upload('other')))).toBeNull()
  const path = await upload()
  expect(
    await captureAttachmentEvidence(scope, body(path), undefined, AbortSignal.abort())
  ).toBeNull()
  expect(await captureAttachmentEvidence(scope, body(join(path, 'extra')))).toBeNull()
  await link(path, join(scope.stateDirectory, 'alias'))
  expect(await captureAttachmentEvidence(scope, body(path))).toBeNull()
})
