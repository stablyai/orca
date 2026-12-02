import { expect, it } from 'vitest'
import type { RpcContext } from '../core'
import { BOT_DINGTALK_METHODS } from './bots-dingtalk'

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
