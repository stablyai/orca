import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => root, on: () => {} } }))

const EXTENSION_ID = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'

let root: string
let closeStore: (() => Promise<void>) | null = null

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-dnr-test-match-'))
})

afterEach(async () => {
  await closeStore?.()
  closeStore = null
  await rm(root, { recursive: true, force: true })
})

async function createTestHarness(hostPermissionsAlwaysRequired = false) {
  vi.resetModules()
  const { DnrEngine } = await import('../declarative-net-request/engine')
  const { DnrExtensionRules } =
    await import('../declarative-net-request/session/browser-extension-dnr-extension-rules')
  const { getBrowserExtensionDnrStore } =
    await import('../declarative-net-request/session/browser-extension-dnr-store')
  const { testDnrMatchOutcome } = await import('./declarative-net-request-test-match')
  closeStore = () => getBrowserExtensionDnrStore().close()
  const extension: Electron.Extension = {
    id: EXTENSION_ID,
    manifest: {},
    name: 'Tester',
    path: root,
    url: '',
    version: '1',
    dynamicId: ''
  }
  const rules = new DnrExtensionRules(
    {
      engine: new DnrEngine(),
      profileId: 'default',
      staticRuleLimit: () => 30_000,
      changed: () => {}
    },
    extension,
    0,
    hostPermissionsAlwaysRequired
  )
  await rules.load()
  return { rules, testDnrMatchOutcome }
}

describe('testDnrMatchOutcome', () => {
  it('enforces declarativeNetRequestWithHostAccess host permissions on block rules', async () => {
    const { rules, testDnrMatchOutcome } = await createTestHarness(true)
    await rules.updateRules(
      'dynamic',
      [],
      [{ id: 1, priority: 1, condition: { urlFilter: 'ads.example' }, action: { type: 'block' } }]
    )
    const denied = await testDnrMatchOutcome(
      rules,
      { url: 'https://ads.example/a.js', type: 'script' },
      () => 'denied',
      { hostPermissionsAlwaysRequired: true }
    )
    const allowed = await testDnrMatchOutcome(
      rules,
      { url: 'https://ads.example/a.js', type: 'script' },
      () => 'allowed',
      { hostPermissionsAlwaysRequired: true }
    )
    expect(denied).toEqual({ matchedRules: [] })
    expect(allowed).toEqual({ matchedRules: [{ ruleId: 1, rulesetId: '_dynamic' }] })
  })

  it('waits for queued rule updates before evaluating attached rulesets', async () => {
    const { rules, testDnrMatchOutcome } = await createTestHarness()
    expect(
      await testDnrMatchOutcome(
        rules,
        { url: 'https://queued.example/a.js', type: 'script' },
        () => 'allowed'
      )
    ).toEqual({ matchedRules: [] })

    let releaseGate!: () => void
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve
    })
    const hold = rules.enqueue(() => gate)
    const update = rules.updateRules(
      'dynamic',
      [],
      [
        {
          id: 7,
          priority: 1,
          condition: { urlFilter: 'queued.example' },
          action: { type: 'block' }
        }
      ]
    )
    const outcome = testDnrMatchOutcome(
      rules,
      { url: 'https://queued.example/a.js', type: 'script' },
      () => 'allowed'
    )
    await Promise.all([
      import('../declarative-net-request/engine'),
      import('../declarative-net-request/matching/ruleset-matcher')
    ])
    await Promise.resolve()
    releaseGate()
    await Promise.all([hold, update])
    expect(await outcome).toEqual({ matchedRules: [{ ruleId: 7, rulesetId: '_dynamic' }] })
  })
})
