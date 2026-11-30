import { expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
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

it('shares the 15s baseline deadline across fitting and original reads', async () => {
  const folder = await mkdtemp(join(cwd, 'orca-acp-original-read-'))
  const image = join(folder, 'retry.png')
  await writeFile(image, Buffer.from([1, 2]))
  const body: AgentJournalMessageItem = {
    ...original,
    blocks: [{ type: 'image-ref', path: image }]
  }
  const deadline = new AbortController()
  const timer = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal)
  const prepared = Promise.withResolvers<AgentJournalMessageItem>()
  const started = Promise.withResolvers<AbortSignal | undefined>()
  const fitting = acpPromptBlocks(body, true, undefined, (_message, signal) => {
    started.resolve(signal)
    return prepared.promise
  })
  try {
    const receivedSignal = await started.promise
    expect(timer).toHaveBeenCalledTimes(1)
    expect(timer).toHaveBeenCalledWith(15_000)
    expect(receivedSignal).toBe(deadline.signal)
    prepared.resolve(body)
    await expect(fitting).resolves.toEqual([{ type: 'image', mimeType: 'image/png', data: 'AQI=' }])
  } finally {
    prepared.resolve(body)
    timer.mockRestore()
    await rm(folder, { recursive: true, force: true })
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
