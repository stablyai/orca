import { expect, it } from 'vitest'
import { OMP_SIDE_CHAT_DIR_ENV } from '../../../../shared/agent-launch/side-chat/omp-side-chat-session'
import { createAgentStatusExtensionHarness } from './agent-status-extension-test-harness'

function sessionContext(file: string) {
  return {
    sessionManager: {
      getSessionId: () => 'side',
      getSessionFile: () => file,
      getHeader: () => ({ parentSession: 'parent-id' })
    }
  }
}

async function runSession(dir: string, file: string) {
  const h = createAgentStatusExtensionHarness({
    kind: 'omp',
    env: { [OMP_SIDE_CHAT_DIR_ENV]: dir }
  })
  await h.callHook('session_start', {}, sessionContext(file))
  await h.callHook('session_shutdown', {})
  return h
}

it.each([
  ['/sessions/p/.orca-side-chats/side-1', '/'],
  ['C:\\sessions\\p\\.orca-side-chats\\side-1', '\\']
])(
  'a side chat in %s gets one hidden boundary and its folder is deleted on shutdown',
  async (dir, separator) => {
    const h = await runSession(dir, `${dir}${separator}session.jsonl`)
    expect(h.sendMessageMock).toHaveBeenCalledOnce()
    expect(h.sendMessageMock.mock.calls[0][0]).toMatchObject({
      customType: 'orca-side-chat-boundary',
      display: false
    })
    expect(h.processEnv[OMP_SIDE_CHAT_DIR_ENV]).toBeUndefined()
    expect(h.fsMock.rmSync).toHaveBeenCalledExactlyOnceWith(dir, { recursive: true, force: true })
  }
)

// The folder is removed recursively, so any session outside it must never claim it.
it.each([
  ['outside the folder', '/sessions/p/other.jsonl'],
  ['in a sibling sharing its prefix', '/sessions/p/.orca-side-chats/side-1-2/session.jsonl']
])('a session %s gets no boundary and deletes nothing', async (_label, file) => {
  const h = await runSession('/sessions/p/.orca-side-chats/side-1', file)
  expect(h.sendMessageMock).not.toHaveBeenCalled()
  expect(h.fsMock.rmSync).not.toHaveBeenCalled()
})
