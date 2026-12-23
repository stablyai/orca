import { expect, it } from 'vitest'
import { editFilesFromToolPair } from '../../../shared/native-chat/tools/native-chat-edit-normalize'
import {
  editFilesFromPatchText,
  type NativeChatEditFileSummary
} from '../../../shared/native-chat/tools/native-chat-edit-patch-files'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import { AREAL_ACP_DIALECT } from '../acp-dialects/areal-dialect'
import { CODEBUDDY_ACP_DIALECT } from '../acp-dialects/codebuddy-dialect'
import { CURSOR_ACP_DIALECT } from '../acp-dialects/cursor-dialect'
import { GROK_ACP_DIALECT } from '../acp-dialects/grok-dialect'
import { HERMES_ACP_DIALECT } from '../acp-dialects/hermes-dialect'
import { OMP_ACP_DIALECT } from '../acp-dialects/omp-dialect'
import { OPENCODE_ACP_DIALECT } from '../acp-dialects/opencode-dialect'
import { QODER_CN_ACP_DIALECT } from '../acp-dialects/qoder-cn-dialect'
import { QWEN_CODE_ACP_DIALECT } from '../acp-dialects/qwen-code-dialect'
import { AcpTimelineTranslator } from './acp-timeline-translator'

function diffCard(
  diff: Record<string, unknown>,
  dialect?: AcpDialect
): NativeChatEditFileSummary | undefined {
  const lane = new AcpTimelineTranslator({ sessionId: 's', dialect })
  lane.openPrompt('p', 1)
  const events = lane.notification(
    'session/update',
    {
      sessionId: 's',
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'write',
        kind: 'edit',
        title: 'Write',
        status: 'completed',
        content: [{ type: 'diff', path: '/repo/notes.txt', ...diff }]
      }
    },
    2
  )
  for (const event of events) {
    if ('body' in event && event.body.kind === 'diff') {
      return editFilesFromPatchText(event.body.patch.head, event.body.path, true)?.[0]
    }
  }
  throw new Error('no diff event')
}

it.each([OPENCODE_ACP_DIALECT, AREAL_ACP_DIALECT])(
  'shows a file the agent created as added and an existing file as edited',
  (dialect) => {
    const card = (diff: Record<string, unknown>) => diffCard(diff, dialect)
    expect(card({ oldText: null, newText: 'a\nb\n' })).toMatchObject({
      changeKind: 'added',
      added: 2,
      removed: 0
    })
    expect(card({ newText: 'a\nb' })).toMatchObject({ changeKind: 'added', added: 2, removed: 0 })
    // An empty string is an existing empty file.
    expect(card({ oldText: '', newText: 'a\n' })).toMatchObject({
      changeKind: 'edited',
      added: 1,
      removed: 0
    })
    expect(card({ oldText: 'a\nb\n', newText: 'a\nc\n' })).toMatchObject({
      changeKind: 'edited',
      added: 1,
      removed: 1
    })
  }
)

it('keeps a diff with no old text an edit for agents that also send none when overwriting', () => {
  // CodeBuddy and Qoder send every Write with null old text; so do Hermes skill_manage and
  // multi-file patches.
  for (const dialect of [
    undefined,
    CODEBUDDY_ACP_DIALECT,
    QODER_CN_ACP_DIALECT,
    QWEN_CODE_ACP_DIALECT,
    HERMES_ACP_DIALECT
  ]) {
    expect(diffCard({ oldText: null, newText: 'a\n' }, dialect)).toMatchObject({
      changeKind: 'edited',
      added: 1,
      removed: 0
    })
  }
})

it("reads only Cursor's /dev/null new file marker as added", () => {
  const card = (diff: Record<string, unknown>) => diffCard(diff, CURSOR_ACP_DIALECT)
  expect(card({ oldText: '-- /dev/null', newText: '++ b/notes.txt\na\n' })).toMatchObject({
    changeKind: 'added',
    added: 1,
    removed: 0
  })
  expect(card({ oldText: null, newText: 'a\nb\n' })).toMatchObject({
    changeKind: 'edited',
    added: 2,
    removed: 0
  })
  expect(card({ newText: 'a\n' })).toMatchObject({ changeKind: 'edited', added: 1, removed: 0 })
})

it("reads Grok's Bash exit_code only where it is the command's real exit", () => {
  const bash = (fields: Record<string, unknown>) => ({
    type: 'Bash',
    output: [],
    output_for_prompt: '',
    exit_code: 0,
    command: 'npm test',
    truncated: false,
    signal: null,
    timed_out: false,
    current_dir: '/repo',
    ...fields
  })
  const exitCode = (status: string, rawOutput: Record<string, unknown>) => {
    const lane = new AcpTimelineTranslator({ sessionId: 's', dialect: GROK_ACP_DIALECT })
    lane.openPrompt('p', 1)
    const events = lane.notification(
      'session/update',
      {
        sessionId: 's',
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'c',
          title: 'npm test',
          status,
          rawOutput
        }
      },
      2
    )
    const call = events.find((event) => 'body' in event && event.body.kind === 'tool-call')
    return call && 'body' in call && call.body.kind === 'tool-call' ? call.body.exitCode : null
  }
  // Grok reports a non-zero exit with no signal as completed.
  expect(exitCode('completed', bash({ exit_code: 1 }))).toBe(1)
  expect(exitCode('failed', bash({ exit_code: 2 }))).toBe(2)
  expect(exitCode('in_progress', bash({}))).toBeUndefined()
  expect(exitCode('failed', bash({ exit_code: -1 }))).toBeUndefined()
  // Grep exits 1 for no matches.
  expect(exitCode('completed', { type: 'GrepSearch', exit_code: 1 })).toBeUndefined()
})

it('lists an OMP file write as a changed file with every line added', () => {
  const lane = new AcpTimelineTranslator({ sessionId: 's', dialect: OMP_ACP_DIALECT })
  lane.openPrompt('p', 1)
  const update = (fields: Record<string, unknown>, at: number) =>
    lane.notification(
      'session/update',
      { sessionId: 's', update: { toolCallId: 'c', ...fields } },
      at
    )
  update(
    {
      sessionUpdate: 'tool_call',
      name: 'write',
      title: 'write',
      kind: 'edit',
      status: 'pending',
      rawInput: { path: 'notes.md', content: 'a\nb\n' }
    },
    2
  )
  const events = update(
    {
      sessionUpdate: 'tool_call_update',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: 'Successfully wrote 4 bytes' } }]
    },
    3
  )
  const close = events.find((event) => event.type === 'item.close')
  if (!close || !('body' in close) || close.body.kind !== 'tool-call') {
    throw new Error('no closed tool call')
  }
  const { body } = close
  const output = body.output?.head
  const [written] =
    editFilesFromToolPair({
      name: body.name,
      input: body.input,
      state: body.state,
      ...(output === undefined ? {} : { result: { output } })
    }) ?? []
  expect(written).toMatchObject({ path: 'notes.md', changeKind: 'edited' })
  expect(written?.lines.map((line) => [line.kind, line.text])).toEqual([
    ['add', 'a'],
    ['add', 'b']
  ])
  // OMP's internal URLs and SQLite rows are not workspace files.
  for (const path of ['local:/PLAN.md', 'app.db:users:42']) {
    const opened = update(
      {
        toolCallId: path,
        sessionUpdate: 'tool_call',
        name: 'write',
        title: 'write',
        kind: 'edit',
        status: 'pending',
        rawInput: { path, content: 'a\n' }
      },
      4
    ).find((event) => event.type === 'item.open')
    expect(opened && 'body' in opened && opened.body.kind === 'tool-call' && opened.body.name).toBe(
      'write'
    )
  }
})
