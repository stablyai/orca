// @vitest-environment happy-dom
import { act } from 'react'
import { create, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import { workerMailFixture } from '../../../../../../src/shared/agent-session/orchestration-mail.test-fixture'
import {
  createMobileAgentMessageSource,
  MobileAgentMessageContext
} from './mobile-agent-message-context'
import { useMobileAgentMessageNames } from './use-mobile-agent-message-names'

vi.mock('react-native', () => vi.importActual('react-native-web'))

it('follows a renamed sender chat after mount instead of keeping its saved name', () => {
  const sessionId = '67ce3f7e-0667-41d0-a430-d76829413016'
  const mail = workerMailFixture(2, `orca_session_id:${sessionId}`)
  const senders = [{ ...mail.from.senders[0]!, name: 'Старое имя', relation: undefined }]
  const source = createMobileAgentMessageSource()
  const seen: (readonly (string | null)[])[] = []
  function Probe() {
    seen.push(useMobileAgentMessageNames(senders))
    return null
  }
  let tree!: ReactTestRenderer
  try {
    act(() => {
      tree = create(
        <MobileAgentMessageContext.Provider value={source}>
          <Probe />
        </MobileAgentMessageContext.Provider>
      )
    })
    expect(seen.at(-1)).toEqual(['Старое имя'])
    act(() =>
      source.update(
        [
          {
            type: 'agent-session',
            id: 'renamed-tab',
            sessionId,
            title: 'Анна',
            agent: 'codex',
            isActive: true
          }
        ],
        [],
        1
      )
    )
    expect(seen.at(-1)).toEqual(['Анна'])
  } finally {
    act(() => tree?.unmount())
  }
})
