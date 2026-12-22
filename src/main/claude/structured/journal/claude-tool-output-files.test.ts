import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { agentSessionAttachmentStoreRoot } from '../../../native-chat/agent-session-attachments/agent-session-attachment-references'
import { AgentSessionAttachmentStore } from '../../../native-chat/agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { claudeToolOutputFiles } from './claude-tool-output-files'

const text = (value: string) => ({ type: 'text', text: value })

function files(name: string, content: unknown) {
  const tool = { id: 'call', name, input: {} }
  return claudeToolOutputFiles(
    tool,
    { toolUseId: 'call', output: '', failed: false, content },
    false
  )
}

// The lines Claude Code 2.1.353 writes for an MCP tool's audio, blob and resource link.
const SAVED = [
  text('[Audio from stub] Binary content (audio/mpeg, 94.3KB) saved to /c/tool results/a.mp3'),
  text(
    '[Resource from stub at stub://clip.webm] Binary content (video/webm, 666 bytes) saved to /c/b.webm'
  ),
  text('[Resource link: demo.mp4] file:///work/My%20demo.mp4')
]

it('finds the files Claude saved for an MCP tool', () => {
  expect(files('mcp__stub__record', SAVED)).toEqual({
    outputMediaPaths: ['/c/tool results/a.mp3', '/c/b.webm', '/work/My demo.mp4']
  })
})

it('keeps the files Claude saved alongside the ones the result carries inline', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-claude-output-'))
  const store = new AgentSessionAttachmentStore(agentSessionAttachmentStoreRoot(directory), {
    hasSession: () => true
  })
  setAgentSessionAttachmentStore(store)
  try {
    const inline = {
      type: 'audio',
      mimeType: 'audio/mpeg',
      data: Buffer.from('a').toString('base64')
    }
    const tool = { id: 'call', name: 'mcp__stub__record', input: {} }
    const { outputMediaPaths } = claudeToolOutputFiles(
      tool,
      { toolUseId: 'call', output: '', failed: false, content: [SAVED[0], inline] },
      true
    )
    expect(outputMediaPaths).toHaveLength(2)
    expect(outputMediaPaths?.[0]).toBe('/c/tool results/a.mp3')
    await store.whenWritten(outputMediaPaths![1]!)
  } finally {
    setAgentSessionAttachmentStore(null)
    await rm(directory, { recursive: true, force: true })
  }
})

it('ignores the same lines when another tool prints them or text surrounds them', () => {
  expect(files('Bash', SAVED)).toEqual({})
  expect(
    files('mcp__stub__log', [
      text('log:\n[Audio from stub] Binary content (audio/mpeg, 1KB) saved to /c/a.mp3'),
      text('[Audio from stub] Binary content (audio/mpeg, 1KB) saved to /c/secret.txt')
    ])
  ).toEqual({})
})
