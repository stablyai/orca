import { expect, it } from 'vitest'
import { workerApprovalOption } from '../../runtime/orchestration/workers/approvals/worker-approval'
import { translateAcpRequest } from '../requests/acp-timeline-requests'
import { AcpItemOwnership } from '../timeline/acp-item-ownership'
import { AcpToolTimeline } from '../timeline/acp-tool-timeline'
import { QWEN_CODE_ACP_DIALECT } from './qwen-code-dialect'

function permission(secondId: string) {
  const { presentation } = translateAcpRequest(
    'session/request_permission',
    {
      sessionId: 's',
      toolCall: { toolCallId: 'tool' },
      options: [
        { kind: 'allow_once', optionId: secondId, name: 'Allow and switch modes' },
        { kind: 'allow_once', optionId: 'proceed_once', name: 'Allow' },
        { kind: 'reject_once', optionId: 'cancel', name: 'Reject' }
      ]
    },
    1,
    {
      sessionId: 's',
      dialect: QWEN_CODE_ACP_DIALECT,
      tools: new AcpToolTimeline(new AcpItemOwnership())
    }
  )
  if (presentation?.body.kind !== 'approval') {
    throw new Error('Expected a Qwen permission prompt')
  }
  return { options: presentation.body.options, reply: presentation.reply }
}

it('lets a coordinator allow one Qwen call without selecting a permission mode change', () => {
  const switchMode = 'proceed_once_and_switch_to_default'
  const { options, reply } = permission(switchMode)
  expect(workerApprovalOption(options, 'allow')?.id).toBe('proceed_once')
  expect(workerApprovalOption(options, 'deny')?.id).toBe('cancel')
  expect(options.map((option) => option.id)).toEqual([switchMode, 'proceed_once', 'cancel'])
  expect(reply({ kind: 'option', optionId: switchMode })).toEqual({
    outcome: { outcome: 'selected', optionId: switchMode }
  })
  expect(workerApprovalOption(permission('unknown').options, 'allow')).toBeNull()
})
