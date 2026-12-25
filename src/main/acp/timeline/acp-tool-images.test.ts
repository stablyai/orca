import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  AgentJournalItemBodySchema,
  isAdmissibleAgentJournalItemBody
} from '../../../shared/agent-session/journal/agent-session-journal-schemas'
import type { AgentJournalToolCallItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { structuredAgentSessionToolCallBlock } from '../../../shared/agent-session/view/messages/structured-agent-session-tool-call-block'
import type { NativeChatToolCallBlock } from '../../../shared/native-chat/native-chat-types'
import { nativeChatToolRunViewedImages } from '../../../shared/native-chat/tools/native-chat-tool-viewed-images'
import { markUnclaimedUploadForSweep } from '../../native-chat/agent-session-attachments/agent-session-attachment-claims'
import { agentSessionAttachmentStoreRoot } from '../../native-chat/agent-session-attachments/agent-session-attachment-references'
import { AgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import type { JournalWriterCommand } from '../../native-chat/agent-session-journal/writing/journal-writer-command'
import type { JournalWriterPublication } from '../../native-chat/agent-session-journal/writing/journal-writer-changes'
import { claimJournalSqlItemInputs } from '../../native-chat/agent-session-journal/items/journal-sql-item-claims'
import {
  closeTestJournalHostDatabases,
  openTestJournalHostDatabase
} from '../../native-chat/agent-session-journal/store-lifecycle/journal-host-database-test-support'
import { OPENCODE_ACP_DIALECT } from '../acp-dialects/opencode-dialect'
import { AcpTimelineTranslator } from './acp-timeline-translator'

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64'
)
const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64')

let stateDirectory: string
let store: AgentSessionAttachmentStore

beforeEach(async () => {
  stateDirectory = await mkdtemp(join(tmpdir(), 'orca-acp-tool-images-'))
  store = new AgentSessionAttachmentStore(agentSessionAttachmentStoreRoot(stateDirectory), {
    hasSession: () => true
  })
  setAgentSessionAttachmentStore(store)
})

afterEach(async () => {
  setAgentSessionAttachmentStore(null)
  await closeTestJournalHostDatabases()
  await rm(stateDirectory, { recursive: true, force: true })
})

function toolBody(
  lane: AcpTimelineTranslator,
  update: Record<string, unknown>
): AgentJournalToolCallItem {
  const events = lane.notification('session/update', { sessionId: 's', update }, 2)
  expect(events.filter((event) => event.type === 'provider.frame')).toEqual([])
  for (const event of events) {
    if ('body' in event && event.body.kind === 'tool-call') {
      return event.body
    }
  }
  throw new Error('no tool-call event')
}

function expectKeptFromSweep(body: AgentJournalToolCallItem, path: string): void {
  const journal = openTestJournalHostDatabase(stateDirectory)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the claim step reads only target.sessionId, operation.kind and savedAt
  const command = {
    target: { sessionId: 'session-1', epoch: 'epoch', ownerToken: 'owner' },
    operation: { kind: 'item' },
    savedAt: 1
  } as unknown as JournalWriterCommand
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the claim step reads only items[].body
  const publication = { items: [{ body }] } as unknown as JournalWriterPublication
  journal.transaction((db) => claimJournalSqlItemInputs(db, stateDirectory, command, publication))
  expect(
    journal.writeAutocommit((db) =>
      markUnclaimedUploadForSweep(db, dirname(path).split(/[\\/]/).pop()!, 1)
    )
  ).toBe(false)
}

it('keeps a pathless tool image once, by reference, through journal, wire, preview and sweep', async () => {
  const lane = new AcpTimelineTranslator({ sessionId: 's', dialect: OPENCODE_ACP_DIALECT })
  lane.openPrompt('p', 1)
  const content = [
    {
      type: 'content',
      content: { type: 'image', mimeType: 'IMAGE/PNG', data: PNG.toString('base64') }
    }
  ]
  const running = toolBody(lane, {
    sessionUpdate: 'tool_call',
    toolCallId: 'shot',
    title: 'Screenshot',
    status: 'in_progress',
    content
  })
  const [path] = running.outputImagePaths ?? []
  await store.whenWritten(path!)
  expect(await readFile(path!)).toEqual(PNG)
  toolBody(lane, { sessionUpdate: 'tool_call_update', toolCallId: 'shot', content })
  const completed = toolBody(lane, {
    sessionUpdate: 'tool_call_update',
    toolCallId: 'shot',
    status: 'completed'
  })
  expect(completed.outputImagePaths).toEqual([path])
  await store.whenWritten(path!)
  expect(await readdir(store.rootDir)).toHaveLength(1)

  expect(AgentJournalItemBodySchema.parse(JSON.parse(JSON.stringify(completed)))).toEqual(completed)
  expect(
    nativeChatToolRunViewedImages([structuredAgentSessionToolCallBlock(completed, 'item')])
  ).toEqual([{ type: 'image-ref', path }])

  expectKeptFromSweep(completed, path!)
})

it('keeps each file a read named, with the newest picture it returned as the fallback', async () => {
  const lane = new AcpTimelineTranslator({ sessionId: 's', dialect: OPENCODE_ACP_DIALECT })
  lane.openPrompt('p', 1)
  const call = (toolCallId: string, fields: object, ...images: Buffer[]): NativeChatToolCallBlock =>
    structuredAgentSessionToolCallBlock(
      toolBody(lane, {
        sessionUpdate: 'tool_call',
        toolCallId,
        status: 'completed',
        ...fields,
        content: images.map((bytes) => ({
          type: 'content',
          content: {
            type: 'image',
            mimeType: bytes === PNG ? 'image/png' : 'image/gif',
            data: bytes.toString('base64')
          }
        }))
      }),
      toolCallId
    )
  const read = (filePath: string): object => ({
    title: 'read',
    kind: 'read',
    rawInput: { filePath }
  })
  const shot = call('shot', { title: 'Screenshot' }, GIF)
  const [shotPath] = shot.outputImagePaths ?? []
  const images = nativeChatToolRunViewedImages([
    shot,
    call('own', read(shotPath!), GIF),
    call('first', read('/agent-host/diagram.png'), GIF),
    call('latest', read('/agent-host/diagram.png'), PNG),
    call('unchanged', read('/agent-host/diagram.png')),
    call('twin', read('/agent-host/copy.png'), PNG)
  ])
  const saved = images[1]?.fallbackPath
  // Released clients draw `outputImagePaths` instead of the file, so a read must not use it.
  const again = call('again', read('/agent-host/diagram.png'), PNG)
  expect([again.readImagePaths, again.outputImagePaths]).toEqual([[saved], undefined])
  // Two files with the same bytes stay two images, each under its own name.
  expect(images).toEqual([
    { type: 'image-ref', path: shotPath },
    { type: 'image-ref', path: '/agent-host/diagram.png', fallbackPath: saved },
    { type: 'image-ref', path: '/agent-host/copy.png', fallbackPath: saved }
  ])
  await Promise.all([shotPath!, saved!].map((path) => store.whenWritten(path)))
  expect((await readFile(saved!)).equals(PNG)).toBe(true)
})

it('keeps one saved image in the first read slot when the file path arrives after the pixels', async () => {
  const lane = new AcpTimelineTranslator({ sessionId: 's', dialect: OPENCODE_ACP_DIALECT })
  lane.openPrompt('p', 1)
  const source = join(stateDirectory, 'gone.png')
  const first = toolBody(lane, {
    sessionUpdate: 'tool_call',
    toolCallId: 'first',
    title: 'read',
    kind: 'read',
    status: 'completed',
    rawInput: { filePath: source }
  })
  toolBody(lane, {
    sessionUpdate: 'tool_call',
    toolCallId: 'split',
    title: 'read',
    kind: 'read',
    status: 'in_progress',
    content: [
      {
        type: 'content',
        content: { type: 'image', mimeType: 'image/png', data: PNG.toString('base64') }
      },
      {
        type: 'content',
        content: { type: 'image', mimeType: 'image/gif', data: GIF.toString('base64') }
      }
    ]
  })
  const completed = toolBody(lane, {
    sessionUpdate: 'tool_call_update',
    toolCallId: 'split',
    status: 'completed',
    rawInput: { filePath: source }
  })
  const saved: unknown = JSON.parse(JSON.stringify(completed))
  if (!isAdmissibleAgentJournalItemBody(saved) || saved.kind !== 'tool-call') {
    throw new Error('expected a saved tool call')
  }
  expect(saved.outputImagePaths).toBeUndefined()
  const paths = saved.readImagePaths ?? []
  expect(paths).toHaveLength(2)
  await Promise.all(paths.map((path) => store.whenWritten(path)))
  expectKeptFromSweep(saved, paths[0]!)
  await expect(readFile(source)).rejects.toMatchObject({ code: 'ENOENT' })
  const savedImage = await readFile(paths[0]!)
  expect(savedImage).toHaveLength(PNG.length)
  expect(savedImage.equals(PNG)).toBe(true)

  const blocks = [
    structuredAgentSessionToolCallBlock(first, 'first'),
    structuredAgentSessionToolCallBlock(
      { ...first, callId: 'other', input: { filePath: '/images/other.png' } },
      'other'
    ),
    structuredAgentSessionToolCallBlock(saved, 'split')
  ]
  expect(nativeChatToolRunViewedImages(blocks)).toEqual([
    { type: 'image-ref', path: source, fallbackPath: paths[0] },
    { type: 'image-ref', path: '/images/other.png' }
  ])
})
