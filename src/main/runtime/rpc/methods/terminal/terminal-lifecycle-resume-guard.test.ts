import { afterEach, describe, expect, it, vi } from 'vitest'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  installOwnership,
  PROVIDER_SESSION
} from '../../../../ai-vault/structured-sessions/structured-session-ownership.test-support'
import { TERMINAL_LIFECYCLE_METHODS } from './terminal-lifecycle-methods'

afterEach(() => setStructuredAgentSessionHost(null))

const ownedResume = `codex resume ${PROVIDER_SESSION}`

function runtimeStub() {
  return {
    ensureStructuredAgentSessionHost: vi.fn(async () => undefined),
    answerLayoutWrite: (run: () => Promise<unknown>) => Promise.resolve(run())
  }
}

describe('terminal lifecycle chat-owned resume guard', () => {
  it('refuses terminal.create whose command resumes a chat-owned session', async () => {
    installOwnership()
    const create = TERMINAL_LIFECYCLE_METHODS.find((method) => method.name === 'terminal.create')!
    const params = create.params!.parse({ worktree: 'id:ws', command: ownedResume })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the guard throws before the handler reads any other runtime member.
    const context = { runtime: runtimeStub() } as never
    await expect(create.handler(params, context)).rejects.toThrow('agent_session_conflict')
  })

  it('refuses terminal.split whose command resumes a chat-owned session', async () => {
    installOwnership()
    const split = TERMINAL_LIFECYCLE_METHODS.find((method) => method.name === 'terminal.split')!
    const params = split.params!.parse({ terminal: 'term_handle', command: ownedResume })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the guard throws before the handler reads any other runtime member.
    const context = { runtime: runtimeStub() } as never
    await expect(split.handler(params, context)).rejects.toThrow('agent_session_conflict')
  })
})
