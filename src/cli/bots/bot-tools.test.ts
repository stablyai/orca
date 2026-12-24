import { afterEach, expect, it, vi } from 'vitest'
import type { BotTools } from '../../shared/bot-tools'
import type { HandlerContext } from '../dispatch/dispatch'
import { BOT_TOOLS_HANDLERS } from './bot-tools'

afterEach(() => {
  vi.restoreAllMocks()
})

const TOOLS: BotTools = {
  agent: 'claude',
  own: [{ name: 'notion', detail: 'https://mcp.notion.com/mcp', remote: true }],
  inherited: [{ name: 'github' }]
}

function runRemove(name: string) {
  const call = vi.fn(async (method: string, params?: Record<string, unknown>) =>
    method === 'bots.tools.list' ? { result: TOOLS } : { result: { removed: params?.name } }
  )
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const run = BOT_TOOLS_HANDLERS['bot tools rm']({
    flags: new Map([['name', name]]),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler only calls client.call.
    client: { call } as unknown as HandlerContext['client'],
    cwd: process.cwd(),
    json: false
  })
  return { run, call }
}

it('removes a tool of the bot own', async () => {
  const { run, call } = runRemove('notion')
  await run
  expect(call).toHaveBeenCalledWith(
    'bots.tools.remove',
    expect.objectContaining({ name: 'notion' })
  )
})

it('fails instead of reporting a tool from the owner agent as removed', async () => {
  const { run, call } = runRemove('github')
  await expect(run).rejects.toMatchObject({
    code: 'not_found',
    message: expect.stringContaining("Claude Code's own config")
  })
  expect(call).not.toHaveBeenCalledWith('bots.tools.remove', expect.anything())
})

it('fails for a name the bot has no tool by', async () => {
  const { run, call } = runRemove('notoin')
  await expect(run).rejects.toMatchObject({ code: 'not_found' })
  expect(call).not.toHaveBeenCalledWith('bots.tools.remove', expect.anything())
})
