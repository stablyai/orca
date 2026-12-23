import { expect, it } from 'vitest'
import { openHomeAwareThread, staleHomeTurn } from './codex-home-context'
import { codexSessionLaunchOutgrown } from './codex-background-compaction'
import type { CodexStructuredLaunch } from '../session-lifecycle/codex-structured-session-state'

const limits = { model: 'fixture', window: 200000 }

async function resume(
  fail: boolean,
  previous?: CodexStructuredLaunch['previousHomeContext'],
  kept = false
) {
  const connection = {
    relay: {
      reattached: kept,
      homeContextChanged: false,
      relayId: 'relay',
      ownServer: true,
      releaseOutput: () => {},
      endedWork: () => undefined,
      openWork: () => undefined
    },
    request: async (method: string) => {
      if (method === 'experimentalFeature/list') {
        if (fail) {
          throw new Error('timeout')
        }
        return { data: [{ name: 'subagent_default_context_limits', stage: 'beta' }] }
      }
      if (method === 'model/list') {
        return { data: [{ model: 'fixture' }] }
      }
      return { thread: { id: 'same' }, model: 'fixture' }
    }
  }
  const { state } = await openHomeAwareThread(
    connection,
    {
      command: 'codex',
      args: [],
      codexHome: null,
      cwd: process.cwd(),
      model: 'fixture',
      resumeThreadId: 'same',
      homeContext: limits,
      readHomeContext: () => limits,
      previousHomeContext: previous
    },
    { timeoutMs: 500 },
    { sessionId: 's' },
    () => {}
  )
  return { ...state, connection, ended: false }
}

it('retries a failed probe only once at idle, including across a kept relay', async () => {
  const first = await resume(true)
  const refresh = (session: typeof first, busy = false) =>
    codexSessionLaunchOutgrown(session, false, async () => busy)
  expect(await refresh(first, true)).toBe(false)
  expect(await refresh(first)).toBe(true)
  const kept = await resume(false, first.codexHomeAttempt, true)
  expect(kept.homeContextModel).toBeUndefined()
  expect(await refresh(kept)).toBe(true)
  const recovered = await resume(false, kept.codexHomeAttempt)
  expect(recovered.homeContextModel).toBe('fixture')
  expect(await refresh(await resume(false, recovered.codexHomeAttempt, true))).toBeFalsy()
  expect(staleHomeTurn(recovered, 'other')).toBe(true)
  expect(staleHomeTurn({ ...recovered, readHomeContext: () => undefined }, 'fixture')).toBe(true)
  expect(await refresh(await resume(false, undefined, true))).toBe(true)
  const exhausted = await resume(true, kept.codexHomeAttempt)
  expect(await refresh(exhausted)).toBeFalsy()
  expect(await refresh(await resume(false, exhausted.codexHomeAttempt, true))).toBeFalsy()
})

it('fences first enablement between preflight and dispatch only on the selected model', () => {
  let wanted: typeof limits | undefined
  const host = { readHomeContext: () => wanted }
  expect(staleHomeTurn(host, 'fixture')).toBe(false)
  wanted = limits
  expect(staleHomeTurn(host, 'fixture')).toBe(true)
  expect(staleHomeTurn(host, 'other')).toBe(false)
})
