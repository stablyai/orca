import { expect, it } from 'vitest'
import type { NativeChatToolCallBlock } from '../../../../../../shared/native-chat/native-chat-types'
import {
  nativeChatLiveStepFacts,
  nativeChatLiveStepLabel
} from '../../../../../../shared/native-chat/tools/native-chat-live-step'
import { nativeChatLiveStepOf } from '../../../../../../shared/native-chat/tools/native-chat-tool-run-header'
import { NATIVE_CHAT_LIVE_STEP_WORDS } from './native-chat-tool-run-label'

const call = (name: string, input: Record<string, unknown>, callId: string) =>
  ({ type: 'tool-call', name, input, callId, state: 'running' }) satisfies NativeChatToolCallBlock

const label = (calls: NativeChatToolCallBlock[]) =>
  nativeChatLiveStepLabel(
    nativeChatLiveStepFacts(nativeChatLiveStepOf(calls)!),
    NATIVE_CHAT_LIVE_STEP_WORDS
  )

// A lone running call reads as its own row; two keep the counted run sentence.
const CASES: [string, Record<string, unknown>, string, string][] = [
  ['Read', { file_path: '/w/notes.log' }, 'Reading notes.log', 'Reading 2 files · notes.log'],
  ['Grep', { pattern: 'TODO' }, 'Searching TODO', 'Searching 2 times · TODO'],
  ['list_dir', { path: '/w/src' }, 'Listing /w/src', 'Listing 2 directories · src'],
  ['Bash', { command: 'echo first' }, 'Running echo first', 'Running 2 commands · echo first'],
  ['Bash', { command: 'orca browser goto x.dev' }, 'Running orca', 'Using the browser 2 times'],
  ['Edit', { file_path: '/w/greet.py' }, 'Editing greet.py', 'Editing 2 files · greet.py'],
  [
    'WebSearch',
    { query: 'vitest' },
    'Searching the web vitest',
    'Searching the web 2 times · vitest'
  ],
  ['WebFetch', { url: 'https://example.com' }, 'Fetching example.com', 'Searching the web 2 times'],
  ['mcp__linear__create_issue', { title: 'Bug' }, 'Linear / create issue', 'Using 2 integrations'],
  ['Task', { description: 'Explore' }, 'Subagent Explore', 'Running 2 agents'],
  ['TodoWrite', { todos: [] }, 'TodoWrite', 'Updating the plan 2 times'],
  ['custom_tool', { id: 'x' }, 'custom_tool', 'Using 2 tools']
]

it.each(CASES)('names a lone running %s call itself and counts two', (name, input, one, two) => {
  expect(label([call(name, input, 'a')]).startsWith(one)).toBe(true)
  expect(label([call(name, input, 'a'), call(name, input, 'b')]).startsWith(two)).toBe(true)
})
