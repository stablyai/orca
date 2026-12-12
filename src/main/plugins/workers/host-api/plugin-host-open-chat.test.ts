import { expect, it } from 'vitest'
import { executePluginHostCall, type ExecutePluginHostCallInput } from './plugin-host-methods'
import { pluginHostCallRevoked } from './plugin-host-call-scope'
import {
  pluginChatOpenIsAuthorized,
  pluginChatRecoverySelector,
  registerPluginChatOpen,
  unregisterPluginChatOpen
} from '../../view/plugin-chat-open-admission'

const sessionId = 'orca-chat-321'
const call: ExecutePluginHostCallInput = {
  pluginId: 'dev.chat-navigation',
  method: 'agent.openChat',
  params: { workspaceId: 'folder:sample', orcaSessionId: `orca_session_id:${sessionId}` },
  surface: 'worker',
  grantedCapabilities: ['workspace:write'],
  services: null
}

it('requires a consented worker with workspace write and an Orca session address', async () => {
  await expect(
    executePluginHostCall({ ...call, grantedCapabilities: null })
  ).resolves.toMatchObject({ ok: false, code: 'consent_required' })
  await expect(
    executePluginHostCall({ ...call, grantedCapabilities: ['workspace:read'] })
  ).resolves.toMatchObject({ ok: false, code: 'capability_denied' })
  await expect(executePluginHostCall({ ...call, surface: 'panel' })).resolves.toMatchObject({
    ok: false,
    code: 'not_permitted'
  })
  await expect(
    executePluginHostCall({
      ...call,
      params: { workspaceId: 'folder:sample', orcaSessionId: 'terminal:12345' }
    })
  ).resolves.toMatchObject({ ok: false, code: 'invalid_params' })
  await expect(executePluginHostCall(call)).resolves.toMatchObject({
    ok: false,
    code: 'unavailable'
  })
})

it('binds recovery admission to the exact session and rechecks current approval', () => {
  const controller = new AbortController()
  let approved = true
  const scope = {
    assertActive: () => {
      if (!approved) {
        throw pluginHostCallRevoked()
      }
    },
    signal: controller.signal
  }
  const requestId = 'test-chat-open'
  registerPluginChatOpen(
    requestId,
    { workspaceId: 'folder:sample', orcaSessionId: sessionId, restore: true },
    scope
  )
  try {
    expect(pluginChatOpenIsAuthorized(requestId, sessionId)).toBe(true)
    expect(pluginChatRecoverySelector(requestId, sessionId)).toBe('folder:sample')
    expect(pluginChatRecoverySelector(requestId, 'orca-chat-322')).toBeNull()
    approved = false
    expect(pluginChatOpenIsAuthorized(requestId, sessionId)).toBe(false)
    approved = true
    controller.abort()
    expect(pluginChatOpenIsAuthorized(requestId, sessionId)).toBe(false)
  } finally {
    unregisterPluginChatOpen(requestId)
  }
  expect(pluginChatOpenIsAuthorized(requestId, sessionId)).toBe(false)
})
