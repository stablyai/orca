import type { Bot } from '../../../../shared/bot-types'
import { prepareBotAgentSetupUpdate } from '../../../bots/bot-agent-setup-validation'
import { StaleBotSetupError } from '../../../bots/bot-controller-store'
import type { RpcContext } from '../core'

// Use the same host catalog and option reconciliation as Bot Settings. Recheck
// every seat after discovery and the SQLite durability barrier, before saving Home.
export async function prepareSwitchSave(
  ctx: Pick<RpcContext, 'runtime' | 'caller' | 'signal'>,
  bot: Bot,
  homeId: string,
  owner: string,
  agent: Bot['agent'],
  launch: NonNullable<Bot['launch']> | null
) {
  const prepared = await prepareBotAgentSetupUpdate(
    ctx.runtime,
    bot.id,
    { agent, launch },
    ctx.caller
  )
  return (
    rows: { id: string; state: string; revision: string }[],
    revisions: ReadonlyMap<string, string>
  ) => {
    if (ctx.signal?.aborted || !seatsUnchanged(rows, revisions)) {
      throw new StaleBotSetupError()
    }
    const current = ctx.runtime.bots.list().find((b) => b.id === bot.id)
    if (!current) {
      throw new StaleBotSetupError()
    }
    const setup = prepared.resolve(current)
    return ctx.runtime.bots.setHome(
      bot.id,
      'owner',
      {
        sessionId: homeId,
        agent,
        onlyIfSameHomeRoot: (id) => id,
        switchCommit: owner,
        switchSignal: ctx.signal,
        expectedSetup: { agent: bot.agent, launch: bot.launch }
      },
      { agent, launch: setup ? (setup.launch ?? null) : (current.launch ?? null) }
    )
  }
}

function seatsUnchanged(
  rows: { id: string; state: string; revision: string }[],
  revisions: ReadonlyMap<string, string>
) {
  return (
    rows.length === revisions.size &&
    new Set(rows.map((row) => row.id)).size === revisions.size &&
    rows.every((row) => row.state === 'idle' && revisions.get(row.id) === row.revision)
  )
}
