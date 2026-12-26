import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { OrchestrationSessionActiveRunsResult } from '../../../../../../shared/orchestration/orchestration-caller-status'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

/** A fork copies the conversation, never the Runs its source coordinates; says where their mail goes. */
export async function noticeNativeChatForkSourceRuns(
  target: RuntimeClientTarget,
  sourceSessionId: string
): Promise<void> {
  // Older hosts don't have this read; the fork itself worked, so nothing is said.
  const source = await callRuntimeRpc<OrchestrationSessionActiveRunsResult>(
    target,
    'orchestration.sessionActiveRuns',
    { sessionId: sourceSessionId }
  ).catch(() => null)
  if (!source || source.runIds.length === 0) {
    return
  }
  const { runIds, cliCommand } = source
  toast.info(
    translate(
      'components.native-chat.fork.sourceRuns',
      'Workers still report to the original chat'
    ),
    {
      id: `native-chat-fork-source-runs:${sourceSessionId}`,
      description: translate(
        'components.native-chat.fork.sourceRunsDetail',
        'Worker questions and reports for {{runs}} stay there. To coordinate from the fork instead, ask it to run {{command}}. The fork then releases any other Run it coordinates.',
        {
          runs: runIds.join(', '),
          command: `${cliCommand} orchestration run-use --id ${runIds.length === 1 ? runIds[0] : '<run_id>'}`
        }
      ),
      duration: Infinity
    }
  )
}
