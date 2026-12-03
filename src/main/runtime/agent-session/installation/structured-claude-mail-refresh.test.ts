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

it('keeps the running Claude process when its settings request fails', async () => {
  let rejectSettings = false
  const fixture = await claudePipedFixture({
    refreshAfterFirstLaunch: true,
    readSettings: () => ({ applied: { effort: 'low' }, effective: { fastMode: true } }),
    rejectControl: (child, request) =>
      child === 0 && rejectSettings && request.subtype === 'get_settings'
  })
  try {
    expect(await fixture.host.attach(fixture.caller, fixture.params())).toMatchObject({ ok: true })
    await fixture.healthy('Establish the conversation.')
    const receipt = fixture.record().instructionsKey
    rejectSettings = true
    expect(await fixture.send('Mail during a refused settings read.', MAIL)).toMatchObject({
      ok: true
    })
    await vi.waitFor(async () =>
      expect((await fixture.lastSubmission())?.dispatchState).toBe('rejected')
    )
    expect(fixture.launches).toHaveLength(1)
    expect(fixture.connections[0]?.closed).toBe(false)
    expect(fixture.record().instructionsKey).toBe(receipt)
    expect(JSON.stringify(fixture.writes)).not.toContain('Mail during a refused settings read.')
  } finally {
    await fixture.dispose()
  }
})

it('retires the Claude replacement if Ultracode restoration fails', async () => {
  const fixture = await claudePipedFixture({
    refreshAfterFirstLaunch: true,
    launchArgs: ['--settings', '{"fastMode":false}'],
    readSettings: () => ({
      applied: { effort: 'xhigh', ultracode: true },
      effective: { fastMode: true }
    }),
    rejectControl: (child, request) =>
      child === 1 &&
      request.subtype === 'apply_flag_settings' &&
      JSON.stringify(request.settings).includes('"ultracode":true')
  })
  try {
    expect(await fixture.host.attach(fixture.caller, fixture.params())).toMatchObject({ ok: true })
    await fixture.healthy('Establish the conversation.')
    const receipt = fixture.record().instructionsKey
    expect(await fixture.send('Mail during a refused restore.', MAIL)).toMatchObject({ ok: true })
    await vi.waitFor(async () => {
      expect((await fixture.lastSubmission())?.dispatchState).toBe('rejected')
      expect(fixture.connections[1]?.closed).toBe(true)
    })
    expect(fixture.record().instructionsKey).toBe(receipt)
    expect(JSON.stringify(fixture.writes.filter(({ index }) => index === 1))).not.toContain(
      'Mail during a refused restore.'
    )
  } finally {
    await fixture.dispose()
  }
})
