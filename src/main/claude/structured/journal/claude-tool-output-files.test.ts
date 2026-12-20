import { expect, it } from 'vitest'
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

it('ignores the same lines when another tool prints them or text surrounds them', () => {
  expect(files('Bash', SAVED)).toEqual({})
  expect(
    files('mcp__stub__log', [
      text('log:\n[Audio from stub] Binary content (audio/mpeg, 1KB) saved to /c/a.mp3'),
      text('[Audio from stub] Binary content (audio/mpeg, 1KB) saved to /c/secret.txt')
    ])
  ).toEqual({})
})
