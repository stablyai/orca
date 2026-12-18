import { expect, it } from 'vitest'
import {
  canOpenAgentReplyInLayout,
  provideServerLayoutApplyRoutes
} from './server-layout-apply-routes'
import { createServerLayoutApplyRoute } from './server-layout-stream-policy'

it('allows replies on local layouts and requires reply-view support from the owning server', () => {
  const environmentId = 'host'
  const layouts = new Map([
    ['older', ['layout.intents.v1', 'layout.remoteClient.v1']],
    ['current', ['layout.intents.v1', 'layout.remoteClient.v1', 'layout.agentReply.v1']]
  ])
  const stop = provideServerLayoutApplyRoutes(environmentId, (worktreeId) => {
    const capabilities = layouts.get(worktreeId)
    return capabilities
      ? createServerLayoutApplyRoute({
          environmentId,
          worktreeId,
          capabilities,
          translator: {
            serverTabId: () => null,
            desktopTabId: (_workspace, id) => id,
            serverLayout: () => undefined
          },
          redraw: () => {}
        })
      : null
  })
  try {
    expect(canOpenAgentReplyInLayout(environmentId, 'older')).toBe(false)
    expect(canOpenAgentReplyInLayout(environmentId, 'current')).toBe(true)
    expect(canOpenAgentReplyInLayout(environmentId, 'local-projection')).toBe(true)
    expect(
      canOpenAgentReplyInLayout(environmentId, 'local-projection', ['layout.intents.v1'])
    ).toBe(false)
    expect(
      canOpenAgentReplyInLayout(environmentId, 'local-projection', ['layout.agentReply.v1'])
    ).toBe(true)
    expect(canOpenAgentReplyInLayout(null, 'older')).toBe(true)
  } finally {
    stop()
  }
})
