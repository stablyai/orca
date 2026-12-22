import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { AgentJournalItemBodySchema } from '../../../shared/agent-session/journal/agent-session-journal-schemas'
import {
  agentSessionAttachmentReferences,
  agentSessionAttachmentStoreRoot
} from './agent-session-attachment-references'
import { AgentSessionAttachmentStore } from './agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from './agent-session-attachment-store-registry'
import { storeToolOutputFiles } from './tool-output-files'

const SOUND = Buffer.from('sound')
const data = SOUND.toString('base64')
let directory: string
let store: AgentSessionAttachmentStore

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'orca-tool-output-'))
  store = new AgentSessionAttachmentStore(agentSessionAttachmentStoreRoot(directory), {
    hasSession: () => true
  })
  setAgentSessionAttachmentStore(store)
})

afterEach(async () => {
  setAgentSessionAttachmentStore(null)
  await rm(directory, { recursive: true, force: true })
})

it.each([
  ['an MCP audio part', { type: 'audio', mimeType: 'audio/mpeg', data }, /audio\.mp3$/],
  [
    'an MCP video resource',
    {
      type: 'resource',
      resource: { uri: 'x://clip', mimeType: 'Video/WebM; codecs=vp9', blob: data }
    },
    /video\.webm$/
  ],
  // An extension the player reads as video would draw audio as a blank video.
  ['an MCP WebM audio part', { type: 'audio', mimeType: 'audio/webm', data }, /audio\.weba$/],
  [
    'a Codex audio item',
    { type: 'inputAudio', audioUrl: `data:audio/wav;base64,${data}` },
    /audio\.wav$/
  ]
])('stores %s and keeps it while its tool row is saved', async (_name, part, fileName) => {
  const files = storeToolOutputFiles([part])
  const [path] = files.outputMediaPaths ?? []
  expect(path).toMatch(fileName)
  await store.whenWritten(path!)
  expect(await readFile(path!, 'utf8')).toBe('sound')

  const row = { kind: 'tool-call', name: 'record', input: null, state: 'completed', ...files }
  const saved = AgentJournalItemBodySchema.parse(JSON.parse(JSON.stringify(row)))
  expect(saved).toEqual(row)
  expect(
    agentSessionAttachmentReferences(store.rootDir, {
      ...row,
      kind: 'tool-call',
      state: 'completed'
    }).size
  ).toBe(1)
})

it('stores nothing for markup, fake pictures, text or web links', () => {
  expect(
    storeToolOutputFiles([
      { type: 'image', mimeType: 'image/svg+xml', data },
      { type: 'image', mimeType: 'image/png', data },
      { type: 'resource', resource: { uri: 'x://page', mimeType: 'text/html', blob: data } },
      { type: 'resource_link', name: 'demo', uri: 'https://example.com/demo.mp4' },
      { type: 'inputAudio', audioUrl: 'https://example.com/voice.mp3' },
      { type: 'text', text: '/work/demo.mp4' }
    ])
  ).toEqual({})
})
