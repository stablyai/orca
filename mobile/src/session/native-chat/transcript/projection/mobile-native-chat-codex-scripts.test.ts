import { expect, it } from 'vitest'
import type {
  NativeChatBlock,
  NativeChatMessage
} from '../../../../../../src/shared/native-chat/native-chat-types'
import {
  projectMobileNativeChatMessages,
  type MobileNativeChatProjection
} from './mobile-native-chat-projection'

function row(id: string, ...blocks: NativeChatBlock[]): NativeChatMessage {
  return { id, role: 'assistant', blocks, timestamp: 1, source: 'transcript' }
}

const script = row('script', {
  type: 'tool-call',
  name: 'exec',
  input: 'text(await tools.exec_command(a))',
  callId: 'call'
})
const command = row(
  'exec-1',
  { type: 'tool-call', name: 'shell', input: { command: 'cat .env' }, callId: 'exec-1' },
  { type: 'tool-result', callId: 'exec-1', output: 'KEY=1' }
)

function drawnTools({ rows }: MobileNativeChatProjection): string[] {
  return rows.flatMap(({ blocks }) =>
    blocks.flatMap((block) =>
      block.type === 'tool-call' ? [block.name] : block.type === 'tool-result' ? [block.output] : []
    )
  )
}

it.each([
  ['printed in full', 'KEY=1', ['shell', 'KEY=1']],
  ['shortened by its script', 'KE', ['exec', 'shell', expect.stringContaining('"KE"')]]
])('draws a Codex command %s, live and on opening', (_name, printed, tools) => {
  const result = row('result', {
    type: 'tool-result',
    callId: 'call',
    output: `Script completed\nWall time 0.1 seconds\nOutput:\n{"chunk_id":"a1","wall_time_seconds":0.1,"exit_code":0,"output":${JSON.stringify(printed)}}`
  })
  const running = projectMobileNativeChatMessages(
    [script, command],
    'codex',
    projectMobileNativeChatMessages([script], 'codex')
  )
  expect(drawnTools(running)).toEqual(['exec', 'shell'])

  const rows = [script, command, result]
  expect(drawnTools(projectMobileNativeChatMessages(rows, 'codex', running))).toEqual(tools)
  expect(drawnTools(projectMobileNativeChatMessages(rows, 'codex'))).toEqual(tools)
})
