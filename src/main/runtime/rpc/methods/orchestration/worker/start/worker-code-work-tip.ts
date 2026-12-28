// A worker start's own part of telling an owner that who does code work is theirs to change.
import { sessionCallerOf } from '../../../../../orchestration/addressing/orchestration-caller-identity'
import type { RpcContext } from '../../../../core'
import { ownBotChat } from '../../../bots/items/items-caller'
import { prepareBotWorkIntroTip } from '../../../bots/work-intro'
import { withCodeWorkTipNext } from '../../receipt-next'

type TipContext = Pick<RpcContext, 'runtime' | 'orchestrationCaller'>

/** Call before the start, whose own work record would read as an earlier one. */
export async function prepareCodeWorkTip({
  runtime,
  orchestrationCaller
}: TipContext): Promise<(receipt: unknown) => unknown> {
  const sessionId = sessionCallerOf(orchestrationCaller)?.sessionId
  const writer = sessionId ? ownBotChat(runtime, sessionId) : null
  const intro = writer ? await prepareBotWorkIntroTip(runtime, writer, 'codeWork') : null
  return (receipt) => (intro ? withCodeWorkTipNext(receipt, intro.tip, intro.take) : receipt)
}
