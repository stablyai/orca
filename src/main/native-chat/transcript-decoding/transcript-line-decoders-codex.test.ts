import { describe, expect, it } from 'vitest'
import { buildEditCards } from '../../../shared/native-chat/tools/native-chat-edit-cards'
import { decodeCodexTranscriptLine } from './transcript-line-decoders-codex'

const PATCH = `apply_patch <<'EOF'\n*** Begin Patch\n*** Update File: a.txt\n@@\n-old\n+new\n*** End Patch\nEOF`

function responseItem(payload: Record<string, unknown>): string {
  return JSON.stringify({ type: 'response_item', timestamp: '2026-01-01T00:00:00Z', payload })
}

function decodeToolPair(name: string, input: Record<string, unknown>, output: string) {
  const blocks = [
    responseItem({
      type: 'function_call',
      name,
      call_id: 'call-1',
      arguments: JSON.stringify(input)
    }),
    responseItem({ type: 'function_call_output', call_id: 'call-1', output })
  ].flatMap((line, index) => decodeCodexTranscriptLine(line, `line-${index}`)?.blocks ?? [])
  const result = blocks.find((block) => block.type === 'tool-result')
  return { blocks, result }
}

describe('Codex rollout command results', () => {
  it.each([
    [
      'exec_command',
      { cmd: PATCH },
      'Wall time: 0.0000 seconds\nOutput:\nExit code: 0\nWall time: 0 seconds\nOutput:\nSuccess. Updated the following files:\nM a.txt\n'
    ],
    [
      'shell_command',
      { command: PATCH },
      'Exit code: 0\nWall time: 0.1 seconds\nOutput:\nSuccess. Updated the following files:\nM a.txt\n'
    ]
  ])('shows a diff card for a successful %s apply_patch', (name, input, output) => {
    const { blocks, result } = decodeToolPair(name, input, output)
    const cards = buildEditCards(blocks)

    expect(result).toMatchObject({ type: 'tool-result', output })
    expect([...cards.editCards.values()][0]?.files[0]?.path).toBe('a.txt')
    expect(result && cards.consumedResults.has(result)).toBe(true)
  })

  it.each([
    ['exec_command', { cmd: PATCH }, 'patch rejected by user'],
    ['exec_command', { cmd: PATCH }, 'patch rejected: writing outside of the project'],
    ['exec_command', { cmd: PATCH }, 'execution error: Io(PermissionDenied)'],
    ['exec_command', { cmd: PATCH }, 'Wall time: 0.1 seconds\naborted by user'],
    ['shell_command', { command: PATCH }, 'patch rejected by user'],
    [
      'exec_command',
      { cmd: PATCH },
      'apply_patch verification failed: Failed to find expected lines in a.txt:\nold'
    ],
    [
      'exec_command',
      { cmd: PATCH },
      'Exit code: 1\nWall time: 0 seconds\nOutput:\nFailed to find expected lines in a.txt\n'
    ],
    [
      'exec_command',
      { cmd: `printf x | ${PATCH}` },
      'Chunk ID: 1\nWall time: 0.0100 seconds\nProcess exited with code 1\nOutput:\nFailed\n'
    ],
    [
      'shell_command',
      { command: PATCH },
      'Exit code: 1\nWall time: 0.1 seconds\nOutput:\nFailed to find expected lines in a.txt\n'
    ]
  ])('keeps a %s apply_patch that did not land as a plain row', (name, input, output) => {
    const { blocks, result } = decodeToolPair(name, input, output)
    const cards = buildEditCards(blocks)

    expect(result).toMatchObject({ type: 'tool-result', output })
    expect(cards.editCards.size).toBe(0)
    expect(cards.consumedResults.size).toBe(0)
  })
})
