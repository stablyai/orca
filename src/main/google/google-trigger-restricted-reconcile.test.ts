import { mkdtemp, rm } from 'node:fs/promises'
import type * as os from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AutomationRunEvent } from '../../shared/automation-event-triggers'
import type { RuntimeClientEvent } from '../../shared/remote-runtime/session-graph/runtime-client-events'
import { installManagedPolicy } from '../../shared/orca-profiles/managed-device-policy'
import { parseRawManagedPolicy } from '../../shared/orca-profiles/orca-managed-policy'
import type { AutomationService } from '../automations/automation-service'
import * as api from './google-api-client'
import {
  readGoogleDefaultAccount,
  removeGoogleAccount,
  saveGoogleAccount,
  saveGoogleDefaultAccount
} from './google-credential-store'
import { GoogleTriggerChecker } from './google-trigger-checker'
import { bindGoogleTriggersToAutomations } from './google-trigger-runtime'
import {
  pruneGoogleTriggerState,
  readGoogleTriggerState,
  readGoogleTriggerStateAsync,
  writeGoogleTriggerState,
  writeGoogleTriggerStateAsync,
  type GoogleTriggerState
} from './google-trigger-state'

const home = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async (actual) => ({
  ...(await actual<typeof os>()),
  homedir: () => home.dir
}))
vi.mock('./google-trigger-state-path', () => ({
  googleTriggerStatePath: () => join(home.dir, 'orca-google-triggers.json')
}))

const A = 'a@x.com'
const B = 'b@x.com'
const RECOVERY = 2_000

function save(email: string, status: 'connected' | 'reconnect' = 'connected') {
  return saveGoogleAccount({
    email,
    client: { clientId: 'fixture', clientSecret: 'fixture' },
    refreshToken: null,
    accessToken: null,
    expiresAt: 0,
    grantedScopes: [],
    status,
    services: [],
    connectedAt: email === A ? 1 : 2
  })
}

// At recovery, the gap message is already in history 101. The next check sees the new one.
function gmail(email: string): api.GoogleApi {
  return {
    email,
    get: async (_service, url, read) => {
      const profile = url.endsWith('/profile') && read({ historyId: '101' })
      if (!profile) {
        throw new Error(`Unexpected Google read: ${url}`)
      }
      return profile
    },
    find: async (_service, url, read) => {
      const { pathname, searchParams } = new URL(url)
      if (pathname.endsWith('/history')) {
        const cursor = searchParams.get('startHistoryId')
        if (email === B) {
          return read({ historyId: '200' })
        }
        const id = cursor === '100' ? 'gap' : 'new'
        return read({
          historyId: cursor === '100' ? '101' : '102',
          history: [{ messagesAdded: [{ message: { id, threadId: id } }] }]
        })
      }
      const id = pathname.split('/').at(-1)
      return read({ id, threadId: id, internalDate: id === 'gap' ? '1500' : '2500' })
    },
    send: async () => {
      throw new Error('Unexpected Google write')
    },
    bytes: async () => {
      throw new Error('Unexpected Google download')
    }
  }
}

beforeEach(async () => {
  home.dir = await mkdtemp(join(tmpdir(), 'orca-google-restricted-'))
  vi.spyOn(api, 'googleApi').mockImplementation(async (account) => gmail(account!))
  await save(A)
  await save(B)
  await saveGoogleDefaultAccount(A)
})

afterEach(async () => {
  installManagedPolicy({ status: 'none' })
  vi.restoreAllMocks()
  await rm(home.dir, { recursive: true, force: true })
})

function rule(id: string, account?: string) {
  return {
    id,
    enabled: true,
    bot: { botId: id, runsIn: 'new' as const, resultsTo: 'chat' as const },
    on: [{ id: 'mail', source: 'gmail' as const, event: 'new_email' as const, account }]
  }
}

function host(shared: boolean, useDefault: boolean) {
  const automations = [rule('A', useDefault ? undefined : A), rule('B', B)]
  if (shared) {
    automations.push(rule('C', A))
  }
  const bots = automations.map(({ id }) => ({ id, google: true, googleAccounts: [A, B] }))
  const botWrites = new Set<() => void>()
  const events = new Set<(event: RuntimeClientEvent) => void>()
  const runs: string[] = []
  const runForEvent = async (id: string, event: AutomationRunEvent) => {
    runs.push(`${id} ${event.key}`)
    return null
  }
  const service: Pick<AutomationService, 'onTick' | 'start' | 'stop'> = {
    onTick: null,
    start: () => {},
    stop: () => {}
  }
  bindGoogleTriggersToAutomations(
    service,
    {
      listAutomations: () => automations,
      getBots: () => bots
    },
    {
      runAutomationForEvent: runForEvent,
      onBotsWritten: (listener) => {
        botWrites.add(listener)
        return () => botWrites.delete(listener)
      },
      onClientEvent: (listener) => {
        events.add(listener)
        return () => events.delete(listener)
      }
    }
  )
  service.start()
  return {
    service,
    runs,
    bots,
    automations,
    runForEvent,
    botsWritten: () => botWrites.forEach((listener) => listener()),
    changed: () => events.forEach((listener) => listener({ type: 'automationsChanged' }))
  }
}

it.each([
  'disabled',
  'deleted',
  'Google off',
  'account removed',
  'disconnected',
  'reconnect',
  'default changed',
  'shared account'
])(
  'forgets only the listener interrupted while restricted (%s) before polling resumes',
  async (change) => {
    const shared = change === 'shared account'
    const state: GoogleTriggerState = {
      accounts: { [A]: { historyId: '100' }, [B]: { historyId: '200' } },
      listeners: { 'A a@x.com': 1000, 'B b@x.com': 1000 }
    }
    if (shared) {
      state.listeners['C a@x.com'] = 1000
    }
    writeGoogleTriggerState({
      ...state,
      listeners: { ...state.listeners, 'removed b@x.com': 1000 }
    })
    installManagedPolicy(parseRawManagedPolicy({ disableUnattendedAgents: true }, 'macos-mdm'))
    const { service, runs, bots, automations, runForEvent, botsWritten, changed } = host(
      shared,
      change === 'default changed'
    )
    try {
      service.onTick?.()
      await vi.waitFor(() => expect(readGoogleTriggerState()).toEqual(state))
      if (change === 'Google off' || change === 'account removed') {
        const original = bots[0]!
        bots[0] =
          change === 'Google off'
            ? { ...original, google: false }
            : { ...original, googleAccounts: [B] }
        botsWritten()
        bots[0] = original
        botsWritten()
      } else if (change === 'default changed') {
        await Promise.all([saveGoogleDefaultAccount(B), saveGoogleDefaultAccount(A)])
      } else if (change === 'disconnected' || change === 'reconnect') {
        await Promise.all([
          change === 'disconnected' ? removeGoogleAccount(A) : save(A, 'reconnect'),
          save(A)
        ])
      } else {
        const original = automations[0]!
        automations.splice(0, 1, ...(change === 'deleted' ? [] : [{ ...original, enabled: false }]))
        changed()
        automations.splice(0, change === 'deleted' ? 0 : 1, original)
        changed()
      }
      delete state.listeners['A a@x.com']
      if (!shared) {
        delete state.accounts[A]
      }
      await vi.waitFor(() => expect(readGoogleTriggerState()).toEqual(state))
      expect(api.googleApi).not.toHaveBeenCalled()
      expect(runs).toEqual([])
    } finally {
      service.stop()
    }

    installManagedPolicy({ status: 'none' })
    let now = RECOVERY
    const checker = new GoogleTriggerChecker({
      automations: () => automations,
      bots: () => bots,
      accounts: () => [A, B],
      defaultAccount: readGoogleDefaultAccount,
      api: (email) => api.googleApi(email),
      runForEvent,
      readState: readGoogleTriggerStateAsync,
      writeState: writeGoogleTriggerStateAsync,
      now: () => now,
      tickMs: 60_000
    })
    try {
      await checker.tick()
      expect(readGoogleTriggerState()).toEqual({
        accounts: { [A]: { historyId: '101' }, [B]: { historyId: '200' } },
        listeners: { ...state.listeners, 'A a@x.com': RECOVERY }
      })
      expect(runs).toEqual(shared ? ['C gmail:a@x.com:gap'] : [])
      now += 1_000
      await checker.tick()
      expect(runs).toEqual(
        shared
          ? ['C gmail:a@x.com:gap', 'A gmail:a@x.com:new', 'C gmail:a@x.com:new']
          : ['A gmail:a@x.com:new']
      )
    } finally {
      checker.stop()
    }
  }
)

it('drops queued snapshots on stop and starts a fresh restricted reconciliation on restart', async () => {
  installManagedPolicy(parseRawManagedPolicy({ disableUnattendedAgents: true }, 'macos-mdm'))
  const state = { accounts: { [A]: { historyId: '100' } }, listeners: { 'A a@x.com': 1000 } }
  writeGoogleTriggerState({ ...state, listeners: { ...state.listeners, 'gone a@x.com': 1000 } })
  const { service, bots, botsWritten, runs } = host(false, false)
  try {
    const original = bots[0]!
    bots[0] = { ...original, google: false }
    botsWritten()
    service.stop()
    bots[0] = original
    service.start()
    await vi.waitFor(() => expect(readGoogleTriggerState()).toEqual(state))
    bots[0] = { ...original, google: false }
    botsWritten()
    await vi.waitFor(() =>
      expect(readGoogleTriggerState()).toEqual({ accounts: {}, listeners: {} })
    )
    expect(runs).toEqual([])
    expect(api.googleApi).not.toHaveBeenCalled()
  } finally {
    service.stop()
  }
})

it('does not replay gap mail when a rule returns before the idle prune finishes', async () => {
  writeGoogleTriggerState({
    accounts: { [A]: { historyId: '100' } },
    listeners: { 'A a@x.com': 1000 }
  })
  const { service, runs, automations } = host(false, false)
  try {
    const rules = automations.splice(0)
    service.onTick?.()
    automations.push(...rules)
    service.onTick?.()
    await vi.waitFor(() => expect(readGoogleTriggerState().accounts[A]?.historyId).toBe('101'))
    expect(runs).toEqual([])
  } finally {
    service.stop()
  }
})

it('keeps an uninterrupted rule listening from its saved Gmail history on ordinary ticks', async () => {
  writeGoogleTriggerState({
    accounts: { [A]: { historyId: '100' }, [B]: { historyId: '200' } },
    listeners: { 'A a@x.com': 1000, 'B b@x.com': 1000 }
  })
  const { service, runs } = host(false, false)
  try {
    service.onTick?.()
    await vi.waitFor(() => expect(readGoogleTriggerState().accounts[A]?.historyId).toBe('101'))
    service.onTick?.()
    await vi.waitFor(() => expect(readGoogleTriggerState().accounts[A]?.historyId).toBe('102'))
    expect(runs).toEqual(['A gmail:a@x.com:gap', 'A gmail:a@x.com:new'])
  } finally {
    service.stop()
  }
})

it('forgets only Gmail history when Calendar is still listening, without creating new listeners', () => {
  const calendars = { primary: { syncToken: 'continue' } }
  const state = {
    accounts: { [A]: { historyId: '100', calendars } },
    listeners: { 'A a@x.com': 1000 }
  }
  const targets = ['A', 'C'].map((botId) => ({
    botId,
    account: A,
    rule: {
      id: 'calendar',
      source: 'calendar' as const,
      event: 'starting_soon' as const,
      minutesBefore: 5
    }
  }))
  expect(pruneGoogleTriggerState(state, targets)).toBe(true)
  expect(state).toEqual({ accounts: { [A]: { calendars } }, listeners: { 'A a@x.com': 1000 } })
  expect(pruneGoogleTriggerState(state, targets)).toBe(false)
})
