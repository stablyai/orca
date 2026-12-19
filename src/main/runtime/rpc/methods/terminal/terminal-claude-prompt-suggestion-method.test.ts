import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { RpcContext } from '../../core'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { watchClaudePromptSuggestion } from '../../../terminal/output/claude-prompt-suggestion-watch'
import { SUBSCRIBE_CLAUDE_PROMPT_SUGGESTION_METHOD } from './terminal-claude-prompt-suggestion-method'
import { TERMINAL_VIEWPORT_METHODS_AFTER_STREAMS } from './terminal-viewport-methods'

const FIXTURES = join(__dirname, '../../../__fixtures__')
// Real Claude Code: a suggestion, then typing over it.
const RECORDING = 'claude-2-1-246-prompt-suggestion'
const SUGGESTION = 'run the tests next'

type Mark = 'suggestion' | 'typed'

function markOffset(mark: Mark): number {
  const meta: unknown = JSON.parse(readFileSync(join(FIXTURES, `${RECORDING}.meta.json`), 'utf8'))
  const marks =
    meta &&
    typeof meta === 'object' &&
    'marks' in meta &&
    meta.marks &&
    typeof meta.marks === 'object'
      ? new Map<string, unknown>(Object.entries(meta.marks))
      : new Map<string, unknown>()
  const offset = marks.get(mark)
  if (typeof offset !== 'number') {
    throw new Error(`${RECORDING}.meta.json has no ${mark} mark`)
  }
  return offset
}

/** Real Claude Code output between two of the recording's settled screens. */
function recording(to: Mark, from?: Mark): string {
  const bytes = readFileSync(join(FIXTURES, `${RECORDING}.txt`))
  return bytes.subarray(from ? markOffset(from) : 0, markOffset(to)).toString('utf8')
}

function runtimeWithPane(): { runtime: OrcaRuntimeService; handle: string } {
  const runtime = new OrcaRuntimeService()
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => 'claude',
    getSize: () => ({ cols: 100, rows: 30 })
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the protected registration a spawned terminal goes through; no public seam exists.
  const internals = runtime as unknown as {
    registerPty: (ptyId: string, worktreeId: string) => void
    issuePtyHandle: (pty: unknown) => void
    ptysById: Map<string, unknown>
    handles: Map<string, unknown>
  }
  internals.registerPty('pty-1', 'wt-1')
  internals.issuePtyHandle(internals.ptysById.get('pty-1'))
  const [handle] = internals.handles.keys()
  if (typeof handle !== 'string') {
    throw new Error('no terminal handle was issued')
  }
  return { runtime, handle }
}

it('withdraws a suggestion on output at once, and offers it again once the screen settles on it', async () => {
  const { runtime } = runtimeWithPane()
  const reads = vi.spyOn(runtime, 'whenScreenModelApplied')
  // Resolves once the host has read the screen after this point; the watcher hears that read first.
  const settledRead = async (): Promise<void> => {
    const after = reads.mock.results.length
    await vi.waitFor(() => expect(reads.mock.results.length).toBeGreaterThan(after))
    await reads.mock.results.at(-1)?.value
  }
  const published: (string | null)[] = []
  const stop = watchClaudePromptSuggestion(runtime, 'pty-1', {
    publish: (text) => published.push(text),
    end: () => {}
  })
  const last = () => published.at(-1)
  let seq = 1
  const feed = async (to: Mark, from?: Mark): Promise<void> => {
    const read = settledRead()
    runtime.onPtyData('pty-1', recording(to, from), ++seq)
    await read
  }
  try {
    await feed('suggestion')
    await vi.waitFor(() => expect(last()).toBe(SUGGESTION))

    // Save and restore the cursor: output that leaves the box as it was still withdraws it first.
    runtime.onPtyData('pty-1', '\x1b7\x1b8', ++seq)
    expect(last()).toBeNull()
    await vi.waitFor(() => expect(last()).toBe(SUGGESTION))

    // Text the user typed is not a suggestion, so null here means the watcher read the new screen.
    await feed('typed', 'suggestion')
    expect(last()).toBeNull()
  } finally {
    stop()
    await runtime.onPtyExit('pty-1', 0)
  }
})

it('releases one stream by the request that opened it and keeps another on the same pane', async () => {
  const { runtime, handle } = runtimeWithPane()
  const context = (requestId: string) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these handlers read only the runtime, the connection, the request id and the abort signal.
    ({
      runtime,
      connectionId: 'phone-1',
      requestId,
      signal: new AbortController().signal
    }) as unknown as RpcContext
  const frames = new Map<string, unknown[]>([
    ['r1', []],
    ['r2', []]
  ])
  try {
    for (const [requestId, received] of frames) {
      await SUBSCRIBE_CLAUDE_PROMPT_SUGGESTION_METHOD.handler(
        { terminal: handle },
        context(requestId),
        (frame) => received.push(frame)
      )
    }
    const unsubscribe = TERMINAL_VIEWPORT_METHODS_AFTER_STREAMS.find(
      (method) => method.name === 'terminal.unsubscribe'
    )
    await unsubscribe?.handler({ subscriptionId: 'r1', requestId: 'r1' }, context('r3'))
    runtime.onPtyData('pty-1', recording('suggestion'), 2)
    await vi.waitFor(() =>
      expect(frames.get('r2')?.at(-1)).toMatchObject({ type: 'suggestion', text: SUGGESTION })
    )
    // The released stream says it ended, as a relay holding its request waits to hear.
    expect(frames.get('r1')).toEqual([{ type: 'suggestion', text: null }, { type: 'end' }])
  } finally {
    await runtime.onPtyExit('pty-1', 0)
  }
})

it('reads a restored snapshot that no output follows, as Claude waits for input', async () => {
  const { runtime } = runtimeWithPane()
  const published: (string | null)[] = []
  const stop = watchClaudePromptSuggestion(runtime, 'pty-1', {
    publish: (text) => published.push(text),
    end: () => {}
  })
  try {
    runtime.seedHeadlessTerminal('pty-1', recording('suggestion'), { cols: 100, rows: 30 })
    await vi.waitFor(() => expect(published.at(-1)).toBe(SUGGESTION))
  } finally {
    stop()
    await runtime.onPtyExit('pty-1', 0)
  }
})

it('ends a watcher opened on a PTY that already exited, once', async () => {
  const { runtime } = runtimeWithPane()
  await runtime.onPtyExit('pty-1', 0)
  const end = vi.fn()
  watchClaudePromptSuggestion(runtime, 'pty-1', { publish: () => {}, end })
  expect(end).toHaveBeenCalledTimes(1)
})
