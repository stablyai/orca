import { expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { formatNativeChatFileReference } from '../../../shared/native-chat/input/composer/agent-image-paste'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { acpDispatchPrompt, acpPromptBlocks } from './acp-prompt-content'

const cwd = tmpdir()
const source = join(cwd, 'orca-unopened-original.png')
const original: AgentJournalMessageItem = {
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'image-ref', path: source }]
}

it.each([100, 1000])(
  'does no fitting for %i prompts on an ACP child without images',
  async (count) => {
    const fit = vi.fn(async (message: AgentJournalMessageItem) => message)
    const child = {
      cwd,
      spec: { agent: 'opencode' as const, dialect: {} },
      connection: { initialize: async () => ({ protocolVersion: 1 as const }) }
    }
    for (let index = 0; index < count; index++) {
      expect(await acpDispatchPrompt(original, child, fit)).toEqual([
        { type: 'text', text: formatNativeChatFileReference(source) }
      ])
    }
    expect(fit).not.toHaveBeenCalled()
  }
)

it('keeps the original path when the fitted file cannot be inlined', async () => {
  const fitted: AgentJournalMessageItem = {
    ...original,
    blocks: [{ type: 'image-ref', path: join(cwd, 'orca-missing-fitted.png') }]
  }
  expect(await acpPromptBlocks(original, true, undefined, async () => fitted)).toEqual([
    { type: 'text', text: formatNativeChatFileReference(source) }
  ])
})

it('includes fitting in the existing prompt deadline and falls back to the original', async () => {
  const deadline = new AbortController()
  const timer = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal)
  const started = Promise.withResolvers<void>()
  const fitting = acpPromptBlocks(original, true, undefined, (_body, signal) => {
    started.resolve()
    return new Promise((_, reject) =>
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
    )
  })
  try {
    await started.promise
    deadline.abort()
    await expect(fitting).resolves.toEqual([
      { type: 'text', text: formatNativeChatFileReference(source) }
    ])
  } finally {
    timer.mockRestore()
  }
})

it.each([21, 210])('skips fitting when %i blocks exceed ACP’s inline count', async (count) => {
  const body: AgentJournalMessageItem = {
    ...original,
    blocks: Array.from({ length: count }, () => ({ type: 'image-ref', path: source }))
  }
  const fit = vi.fn(async (message: AgentJournalMessageItem) => message)
  const blocks = await acpPromptBlocks(body, true, undefined, fit)
  expect(blocks).toEqual(
    Array.from({ length: count }, () => ({
      type: 'text',
      text: formatNativeChatFileReference(source)
    }))
  )
  expect(fit).not.toHaveBeenCalled()
})
