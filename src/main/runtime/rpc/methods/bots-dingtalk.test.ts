import { expect, it, vi } from 'vitest'
import { botOfToken } from '../../../bots/bot-of-caller'
import { botOfSession } from '../../../bots/bot-session-tabs'
import type { RpcContext } from '../core'
import { BOT_DINGTALK_METHODS } from './bots-dingtalk'

vi.mock('../../../bots/bot-of-caller', () => ({ botOfToken: vi.fn() }))
vi.mock('../../../bots/bot-session-tabs', () => ({ botOfSession: vi.fn() }))

it('restricts DingTalk CLI to desktop hosts and grants to their windows', async () => {
  const [status, setAccess, calendars] = BOT_DINGTALK_METHODS
  const localOnly = 'DingTalk CLI is available in local Orca desktop bots.'
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: refused callers never reach the runtime.
  const paired = { caller: { kind: 'paired-device', deviceId: 'device' } } as RpcContext
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: refused callers never reach the runtime.
  const cli = { caller: { kind: 'local-cli' } } as RpcContext
  const headless: RpcContext = {
    ...cli,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: refusal happens at the host check.
    runtime: { servesWithoutWindow: () => true } as RpcContext['runtime']
  }

  expect(() => status.handler({ botId: 'bot' }, paired)).toThrow(localOnly)
  await expect(
    calendars.handler({ botToken: 'token', callerSessionId: 'chat' }, paired)
  ).rejects.toThrow(localOnly)
  await expect(
    calendars.handler({ botToken: 'token', callerSessionId: 'chat' }, headless)
  ).rejects.toThrow(localOnly)
  await expect(setAccess.handler({ botId: 'bot', enabled: true }, cli)).rejects.toThrow(localOnly)
})

it("reads the owner's turn from the session the host verified, not a chat the caller names", async () => {
  const calendars = BOT_DINGTALK_METHODS[2]
  const refused = 'Ask your owner to add DingTalk CLI in Connectors.'
  vi.mocked(botOfToken).mockReturnValue({
    kind: 'bot',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only id and dingtalk are read.
    bot: { id: 'bot', dingtalk: true } as ReturnType<typeof botOfToken> extends { bot: infer B }
      ? B
      : never
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only id is read.
  vi.mocked(botOfSession).mockReturnValue({ id: 'bot' } as NonNullable<
    ReturnType<typeof botOfSession>
  >)
  const ask = (callerSessionId: string) =>
    calendars.handler(
      { botToken: 'token', callerSessionId },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a past identity reaches no runtime.
      {
        caller: { kind: 'local-cli' },
        orchestrationCaller: { sessionId: 'own-chat' },
        runtime: { bots: { enabled: () => true }, servesWithoutWindow: () => false }
      } as RpcContext
    )

  await expect(ask('another-chat')).rejects.toThrow(refused)
  await expect(ask('own-chat')).rejects.not.toThrow(refused)
})
