import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hasBrowserExtensionHostPermission } from '../permissions/browser-extension-permission-grants'
import { canExtensionAccessRequest } from '../permissions/browser-extension-request-host-access'

vi.mock('electron', () => ({ app: { getPath: () => root, on: () => {} } }))

const EXTENSION_ID = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const OTHER_EXTENSION_ID = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'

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

  it('normalizes initiator URLs to origins for host access checks', async () => {
    const { rules, testDnrMatchOutcome } = await createTestHarness()
    await rules.updateRules(
      'dynamic',
      [],
      [
        {
          id: 1,
          priority: 1,
          condition: { urlFilter: 'cdn.example', resourceTypes: ['script'] },
          action: { type: 'redirect', redirect: { url: 'https://alt.example/a.js' } }
        }
      ]
    )
    const accessFor =
      (patterns: string[]) =>
      (info: { url: string; initiator: string | null; tabId: number; type: string }) =>
        canExtensionAccessRequest(EXTENSION_ID, info, (url) =>
          hasBrowserExtensionHostPermission(patterns, url)
        )
          ? ('allowed' as const)
          : ('denied' as const)

    // Exact origin host permission must match a full initiator URL with path or trailing slash.
    expect(
      await testDnrMatchOutcome(
        rules,
        {
          url: 'https://cdn.example/a.js',
          initiator: 'https://app.example/dashboard',
          type: 'script'
        },
        accessFor(['https://cdn.example/*', 'https://app.example/'])
      )
    ).toEqual({ matchedRules: [{ ruleId: 1, rulesetId: '_dynamic' }] })

    // Path-scoped host permission must not match an initiator origin checked at its root.
    expect(
      await testDnrMatchOutcome(
        rules,
        {
          url: 'https://cdn.example/a.js',
          initiator: 'https://app.example/dashboard',
          type: 'script'
        },
        accessFor(['https://cdn.example/*', 'https://app.example/dashboard/*'])
      )
    ).toEqual({ matchedRules: [] })

    // Opaque initiator URLs resolve to "null" and pass initiator host checks, matching live traffic.
    expect(
      await testDnrMatchOutcome(
        rules,
        {
          url: 'https://cdn.example/a.js',
          initiator: 'data:text/html,hi',
          type: 'script'
        },
        accessFor(['https://cdn.example/*'])
      )
    ).toEqual({ matchedRules: [{ ruleId: 1, rulesetId: '_dynamic' }] })
  })

  it('preserves chrome-extension initiator origins for cross-extension isolation', async () => {
    const { rules, testDnrMatchOutcome } = await createTestHarness()
    await rules.updateRules(
      'dynamic',
      [],
      [
        {
          id: 2,
          priority: 1,
          condition: { urlFilter: 'blocked.example', resourceTypes: ['script'] },
          action: { type: 'block' }
        }
      ]
    )

    expect(
      await testDnrMatchOutcome(
        rules,
        {
          url: 'https://blocked.example/a.js',
          initiator: `chrome-extension://${OTHER_EXTENSION_ID}/bg.html`,
          type: 'script'
        },
        () => 'allowed'
      )
    ).toEqual({ matchedRules: [] })

    expect(
      await testDnrMatchOutcome(
        rules,
        {
          url: 'https://blocked.example/a.js',
          initiator: `chrome-extension://${EXTENSION_ID}/popup.html`,
          type: 'script'
        },
        () => 'allowed'
      )
    ).toEqual({ matchedRules: [{ ruleId: 2, rulesetId: '_dynamic' }] })
  })

  it('drops beforeRequest modifyHeaders outprioritized by a response-stage allow alongside higher modifyHeaders', async () => {
    const { rules, testDnrMatchOutcome } = await createTestHarness()
    await rules.updateRules(
      'dynamic',
      [],
      [
        {
          id: 1,
          priority: 1,
          condition: { urlFilter: 'api.example', resourceTypes: ['xmlhttprequest'] },
          action: {
            type: 'modifyHeaders',
            responseHeaders: [{ header: 'x-low', operation: 'set', value: '1' }]
          }
        },
        {
          id: 2,
          priority: 2,
          condition: {
            urlFilter: 'api.example',
            resourceTypes: ['xmlhttprequest'],
            responseHeaders: [{ header: 'content-type', values: ['application/json'] }]
          },
          action: { type: 'allow' }
        },
        {
          id: 3,
          priority: 3,
          condition: {
            urlFilter: 'api.example',
            resourceTypes: ['xmlhttprequest'],
            responseHeaders: [{ header: 'content-type', values: ['application/json'] }]
          },
          action: {
            type: 'modifyHeaders',
            responseHeaders: [{ header: 'x-high', operation: 'set', value: '1' }]
          }
        }
      ]
    )

    expect(
      await testDnrMatchOutcome(
        rules,
        {
          url: 'https://api.example/data',
          type: 'xmlhttprequest',
          responseHeaders: { 'content-type': ['application/json'] }
        },
        () => 'allowed'
      )
    ).toEqual({ matchedRules: [{ ruleId: 3, rulesetId: '_dynamic' }] })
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
