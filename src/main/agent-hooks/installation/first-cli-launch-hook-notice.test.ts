import { beforeEach, describe, expect, it } from 'vitest'
import { readAgentHookAdmission } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookNotice } from '../../../shared/agent-hook-listener/configuration/agent-hook-notice'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { TerminalRunFactsRegister } from '../../runtime/terminal/lifecycle/terminal-run-facts'
import {
  noteCommittedCliAgentLaunch,
  resetFirstCliLaunchHookNoticeForTesting,
  type CliLaunch,
  type FirstCliLaunchStore,
  type FirstCliLaunchVerdict
} from './first-cli-launch-hook-notice'

type Settings = ReturnType<FirstCliLaunchStore['getSettings']>
type TestStore = FirstCliLaunchStore & {
  settings: Settings
  writes: number
  commit: (edit: (current: Settings) => Settings | null) => Promise<void>
}

/** Mirrors the profile's durable queue: one mutation at a time, each judged against the record as it lands. */
function profileStore(settings: Settings): TestStore {
  let queue = Promise.resolve()
  const store: TestStore = {
    settings,
    writes: 0,
    getSettings: () => store.settings,
    commit: (edit) => {
      const run = queue.then(async () => {
        await Promise.resolve()
        const next = edit(store.settings)
        if (next) {
          store.settings = next
          store.writes += 1
        }
      })
      queue = run
      return run
    },
    updateSettingsAndFlush: (_updates, options) =>
      store.commit((current) =>
        options.shouldUpdate(current) ? { ...current, ...options.deriveUpdates(current) } : null
      )
  }
  return store
}

const awaiting = (): Settings => ({
  agentHookAdmission: { version: 3, phase: 'awaiting_launch', selectedHookIds: ['codex', 'claude'] }
})

const parseFailure: AgentHookInstallStatus = {
  agent: 'codex',
  state: 'error',
  configPath: '/tmp/hooks.json',
  managedHooksPresent: false,
  detail: 'Could not parse Codex hooks.json'
}

const register = new TerminalRunFactsRegister()
register.recordSpawnCommit({ id: 'fresh', incarnationId: 'a' })
register.recordSpawnCommit({ id: 'cold', incarnationId: 'b', coldRestore: {} })
register.recordSpawnCommit({ id: 'attached', incarnationId: 'c', isReattach: true })

function launch(
  store: FirstCliLaunchStore,
  verify: () => Promise<FirstCliLaunchVerdict>,
  sent: AgentHookNotice[],
  launchRequest: CliLaunch = {},
  ptyId = 'fresh'
): Promise<boolean> {
  return noteCommittedCliAgentLaunch(
    {
      agent: 'codex',
      launch: launchRequest,
      run: register.read(ptyId, undefined),
      send: (notice) => sent.push(notice)
    },
    { store, verify }
  )
}

describe('first CLI launch hooks notice', () => {
  beforeEach(() => resetFirstCliLaunchHookNoticeForTesting())

  it('settles only the phase, so a durable edit made during verification survives', async () => {
    const store = profileStore(awaiting())
    let finish!: (verdict: FirstCliLaunchVerdict) => void
    const sent: AgentHookNotice[] = []
    const result = launch(store, () => new Promise((resolve) => (finish = resolve)), sent)
    await store.commit((current) => ({
      ...current,
      agentHookAdmission: { version: 3, phase: 'awaiting_launch', selectedHookIds: ['codex'] }
    }))
    finish('installed')
    expect(await result).toBe(true)
    expect(store.settings.agentHookAdmission).toEqual({
      version: 3,
      phase: 'settled',
      selectedHookIds: ['codex']
    })
    expect(sent).toEqual([{ kind: 'on' }])

    resetFirstCliLaunchHookNoticeForTesting()
    const off = profileStore(awaiting())
    const offSent: AgentHookNotice[] = []
    const pending = launch(off, () => new Promise((resolve) => (finish = resolve)), offSent)
    await off.commit((current) => ({ ...current, agentStatusHooksEnabled: false }))
    finish('installed')
    expect(await pending).toBe(false)
    expect(readAgentHookAdmission(off.settings)?.phase).toBe('awaiting_launch')
    expect(offSent).toEqual([])
  })

  it.each([100, 1000])('runs one verification for %i concurrent launches', async (count) => {
    for (const verdict of [parseFailure, 'installed'] as const) {
      resetFirstCliLaunchHookNoticeForTesting()
      const store = profileStore(awaiting())
      let verifications = 0
      const verify = async () => {
        verifications += 1
        return verdict
      }
      const sent: AgentHookNotice[] = []
      const results = await Promise.all(
        Array.from({ length: count }, () => launch(store, verify, sent))
      )
      expect(verifications).toBe(1)
      expect(store.writes).toBe(verdict === 'installed' ? 1 : 0)
      expect(results.filter(Boolean)).toHaveLength(verdict === 'installed' ? 1 : 0)
      expect(sent).toEqual([
        verdict === 'installed' ? { kind: 'on' } : { kind: 'failed', status: parseFailure }
      ])
    }
  })

  it('never counts a restored, reopened, attached or remote launch, even after a restart', async () => {
    const store = profileStore(awaiting())
    let verifications = 0
    const verify = async () => {
      verifications += 1
      return 'installed' as const
    }
    const sent: AgentHookNotice[] = []
    for (const [request, ptyId] of [
      [{ reopensPane: true }, 'fresh'],
      [{ spawnIntent: 'automatic-restore' }, 'fresh'],
      [{ resumeProviderSession: { id: 's' } }, 'fresh'],
      [{ wslDistro: 'Ubuntu' }, 'fresh'],
      [{ connectionId: 'ssh-1' }, 'fresh'],
      [{}, 'cold'],
      [{}, 'attached']
    ] as const) {
      expect(await launch(store, verify, sent, request, ptyId)).toBe(false)
    }
    expect(verifications).toBe(0)
    expect(await launch(store, verify, sent)).toBe(true)

    resetFirstCliLaunchHookNoticeForTesting()
    const reopened = profileStore(JSON.parse(JSON.stringify(store.settings)))
    expect(await launch(reopened, verify, sent)).toBe(false)
    expect(sent).toEqual([{ kind: 'on' }])
  })
})
