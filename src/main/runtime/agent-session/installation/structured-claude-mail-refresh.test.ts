import { expect, it, vi } from 'vitest'
import type { AgentMessageSource } from '../../../../shared/agent-session/journal/agent-session-message-source'
import { claudePipedFixture } from './structured-claude-piped-test-support'

vi.mock(import('../../../provider-process/provider-process-supervisor'), async (original) => {
  const actual = await original()
  return {
    ...actual,
    // The fixture owns its streams and emits child exit directly.
    createProviderSpawnSpec: (...args: Parameters<typeof actual.createProviderSpawnSpec>) => ({
      ...actual.createProviderSpawnSpec(...args),
      supervised: false as const
    })
  }
})

const MAIL: AgentMessageSource = {
  kind: 'agent',
  senders: [],
  orchestration: { message: 'mail-notice', mailbox: 'term_fixture', dispatchId: null, messages: [] }
}

it.each([
  { effort: 'low', ultracode: false, fastMode: false, controls: [] },
  {
    effort: 'xhigh',
    ultracode: true,
    fastMode: true,
    controls: [{ fastMode: true }, { effortLevel: 'xhigh', ultracode: true }]
  }
])(
  'runs the first mail after replacement with Claude’s applied settings ($effort, Fast $fastMode)',
  async ({ effort, ultracode, fastMode, controls }) => {
    let runningSettings: unknown
    const fixture = await claudePipedFixture({
      refreshAfterFirstLaunch: true,
      initialOptions: { effort: 'high', fastMode: String(!fastMode) },
      launchArgs: ultracode ? ['--settings', '{"fastMode":false}'] : [],
      readSettings: (child) => (child === 0 ? runningSettings : null)
    })
    try {
      expect(await fixture.host.attach(fixture.caller, fixture.params())).toMatchObject({
        ok: true
      })
      await fixture.healthy('Establish the conversation.')
      runningSettings = {
        applied: { model: 'claude-sonnet-5', effort, ultracode },
        effective: { fastMode }
      }
      expect(await fixture.send('A message arrived.', MAIL)).toMatchObject({ ok: true })
      await vi.waitFor(() =>
        expect(
          fixture.writes
            .filter(({ index }) => index === 1)
            .map(({ value }) => value)
            .slice(0, controls.length + 1)
        ).toEqual([
          ...controls,
          expect.arrayContaining([expect.objectContaining({ text: 'A message arrived.' })])
        ])
      )
      expect(fixture.launches).toHaveLength(2)
      expect(fixture.launches[1]?.options.effort).toBe(effort)
      if (!ultracode) {
        expect(fixture.launches[1]?.options.settings).toMatchObject({ fastMode: false })
      }
    } finally {
      await fixture.dispose()
    }
  }
)
