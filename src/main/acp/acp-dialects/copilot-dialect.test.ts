import { expect, it } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { itemBlocks } from '../../../shared/agent-session/view/structured-agent-session-item-blocks'
import { resolveExplicitFileLinkTargetPath } from '../../../shared/file-links/explicit-file-link-target'
import { toWindowsHostDrivePath } from '../../../shared/file-links/file-uri-path'
import type { NativeChatMessage } from '../../../shared/native-chat/native-chat-types'
import { nativeChatTurnDiffs } from '../../../shared/native-chat/tools/native-chat-turn-diffs'
import { boundedFrameItem } from '../../native-chat/agent-session-wire/publication/history/agent-session-bounded-frame-item'
import { agentJournalItemForWire } from '../../native-chat/agent-session-wire/publication/history/agent-session-item-wire-form'
import { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'
import { COPILOT_ACP_DIALECT } from './copilot-dialect'

// Copilot titles apply_patch by its tool name, sends the patch as rawInput, and on completion
// rebuilds diff content from the result's git diff, whose paths it roots at `/`.
function applyPatch(
  id: string,
  patch: string,
  diffs: { path: string; oldText?: string; newText: string }[]
) {
  return [
    {
      sessionUpdate: 'tool_call',
      toolCallId: id,
      title: 'apply_patch',
      kind: 'other',
      status: 'pending',
      rawInput: patch
    },
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: id,
      status: 'completed',
      content: diffs.map((diff) => ({ type: 'diff', oldText: '', ...diff })),
      rawOutput: { content: 'Done', detailedContent: 'diff --git …', contents: [] }
    }
  ]
}

type Wire = (item: AgentJournalRenderItem) => AgentJournalRenderItem
const desktop: Wire = (item) => agentJournalItemForWire(item).item
const mobile: Wire = (item) => boundedFrameItem(agentJournalItemForWire(item)).item

function turnFiles(root: string, updates: object[], wire: Wire = desktop) {
  const lane = new AcpTimelineTranslator({ sessionId: 's', dialect: COPILOT_ACP_DIALECT })
  lane.openPrompt('p', 1)
  const bodies = new Map<string, AgentJournalItemBody>()
  for (const update of updates) {
    for (const event of lane.notification('session/update', { sessionId: 's', update }, 2)) {
      if ('item' in event && 'body' in event) {
        bodies.set(event.item, event.body)
      }
    }
  }
  const messages: NativeChatMessage[] = []
  for (const [itemId, body] of bodies) {
    const row = itemBlocks(wire({ itemId, body, revision: 1, sequence: 1, observedAt: 1 }))
    if (row) {
      messages.push({
        id: itemId,
        role: row.role,
        blocks: row.blocks,
        timestamp: 1,
        source: 'transcript'
      })
    }
  }
  // Key a path as the chat's file opener resolves it.
  const fileKey = (path: string) =>
    resolveExplicitFileLinkTargetPath(toWindowsHostDrivePath(path, root, root), root) ?? path
  const turn = nativeChatTurnDiffs(
    messages,
    messages.map(() => 't'),
    undefined,
    undefined,
    fileKey
  ).get('t')
  return turn?.files.map((file) => [fileKey(file.path), file.added, file.removed])
}

function planAndTodo(root: string, sep: string, diffRoot: string, wire?: Wire) {
  const plan = `${root}${sep}plan.md`
  const todo = `${root}${sep}todo.md`
  return turnFiles(
    root,
    [
      ...applyPatch(
        'create',
        `*** Begin Patch\n*** Add File: ${plan}\n+# Plan\n*** Add File: ${todo}\n+- a\n*** End Patch\n`,
        [
          { path: `${diffRoot}/plan.md`, newText: '# Plan' },
          { path: `${diffRoot}/todo.md`, newText: '- a' }
        ]
      ),
      ...applyPatch(
        'update',
        `*** Begin Patch\n*** Update File: ${todo}\n@@\n+- b\n*** End Patch\n`,
        [{ path: `${diffRoot}/todo.md`, newText: '- b' }]
      )
    ],
    wire
  )
}

it('counts each file an apply_patch call changes once, not again for its rebuilt diffs', () => {
  expect(planAndTodo('C:\\r', '\\', '/C:/r')).toEqual([
    ['C:/r/plan.md', 1, 0],
    ['C:/r/todo.md', 2, 0]
  ])
  for (const wire of [desktop, mobile]) {
    expect(planAndTodo('/r', '/', '/r', wire)).toEqual([
      ['/r/plan.md', 1, 0],
      ['/r/todo.md', 2, 0]
    ])
  }
})

it("keeps an apply_patch call's diffs when its card cannot show the edit", () => {
  const diffPaths = (patch: string, status: 'completed' | 'failed') => {
    const lane = new AcpTimelineTranslator({ sessionId: 's', dialect: COPILOT_ACP_DIALECT })
    lane.openPrompt('p', 1)
    const [start, end] = applyPatch('c', patch, [{ path: '/r/a.md', newText: 'a' }])
    return [start, { ...end, status }].flatMap((update) =>
      lane
        .notification('session/update', { sessionId: 's', update }, 2)
        .flatMap((event) =>
          'body' in event && event.body.kind === 'diff' ? [event.body.path] : []
        )
    )
  }
  const patch = '*** Begin Patch\n*** Add File: /r/a.md\n+a\n*** End Patch\n'
  expect(diffPaths(patch, 'completed')).toEqual([])
  expect(diffPaths(patch, 'failed')).toEqual(['/r/a.md'])
  expect(diffPaths('*** Begin Patch\n*** Add File: /r/a.md\n+a\n', 'completed')).toEqual([
    '/r/a.md'
  ])
})

it('keeps the diffs of a patch too large for a mobile row to carry whole', () => {
  const lines = Array.from({ length: 3000 }, (_, index) => `line ${index} of a long generated file`)
  const updates = applyPatch(
    'big',
    `*** Begin Patch\n*** Add File: /r/big.md\n${lines.map((line) => `+${line}`).join('\n')}\n*** Add File: /r/small.md\n+s\n*** End Patch\n`,
    [
      { path: '/r/big.md', newText: lines.join('\n') },
      { path: '/r/small.md', newText: 's' }
    ]
  )
  expect(turnFiles('/r', updates, mobile)?.map(([path]) => path)).toEqual([
    '/r/big.md',
    '/r/small.md'
  ])
})

it('keeps the diffs of a patch that deletes a file, since its section has no body', () => {
  const updates = applyPatch(
    'delete',
    '*** Begin Patch\n*** Delete File: /r/gone.md\n*** Add File: /r/new.md\n+n\n*** End Patch\n',
    [
      { path: '/r/gone.md', oldText: 'a\nb', newText: '' },
      { path: '/r/new.md', newText: 'n' }
    ]
  )
  for (const wire of [desktop, mobile]) {
    expect(turnFiles('/r', updates, wire)?.find(([path]) => path === '/r/gone.md')).toEqual([
      '/r/gone.md',
      0,
      2
    ])
  }
})

it('keeps the diffs of a patch whose indented file header a column-0 parser misses', () => {
  const updates = applyPatch(
    'indented',
    '*** Begin Patch\n*** Add File: /r/a.md\n+a\n  *** Add File: /r/b.md\n+b\n*** End Patch\n',
    [
      { path: '/r/a.md', newText: 'a' },
      { path: '/r/b.md', newText: 'b' }
    ]
  )
  for (const wire of [desktop, mobile]) {
    expect(turnFiles('/r', updates, wire)?.map(([path]) => path)).toEqual(['/r/a.md', '/r/b.md'])
  }
})

it('keeps the diffs when a repeated file section hides a file the parser misses', () => {
  const updates = applyPatch(
    'repeated',
    '*** Begin Patch\n*** Add File: /r/a.md\n+a\n  *** Add File: /r/b.md\n+b\n*** Update File: /r/a.md\n@@\n+c\n*** End Patch\n',
    [
      { path: '/r/a.md', newText: 'a\nc' },
      { path: '/r/b.md', newText: 'b' }
    ]
  )
  for (const wire of [desktop, mobile]) {
    expect(turnFiles('/r', updates, wire)?.map(([path]) => path)).toEqual(['/r/a.md', '/r/b.md'])
  }
})
