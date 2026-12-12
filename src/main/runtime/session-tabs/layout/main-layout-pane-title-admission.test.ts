// Contract: a plugin's queued pane rename commits only if, when it commits, the plugin is still
// approved and the call was not cancelled.
import { describe, expect, it, vi } from 'vitest'
import {
  LEAF_A,
  PTY_A,
  TAB_ID,
  setupMainOwnedWorkspace
} from '../../terminal/layout/main-owned-workspace-runtime-fixture'
import { pluginHostCallRevoked } from '../../../plugins/workers/host-api/plugin-host-call-scope'
import { eraseRpcMethods, type RpcContext } from '../../rpc/core'
import { TERMINAL_QUERY_METHODS } from '../../rpc/methods/terminal/terminal-query-methods'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

type Fixture = Awaited<ReturnType<typeof setupMainOwnedWorkspace>>

const setPaneTitle = eraseRpcMethods(TERMINAL_QUERY_METHODS).find(
  (method) => method.name === 'terminal.setPaneTitle'
)!

/** Holds an earlier durable write on its way to disk until `release`, so later writes queue behind it. */
function holdDisk(fixture: Fixture) {
  const store = fixture.runtime.requireStore()
  let release!: () => void
  const disk = new Promise<void>((resolve) => (release = resolve))
  Object.assign(store, { flushPendingOrThrowAsync: () => disk })
  void store.runDurableMutation!(() => ({ value: true, persist: true }))
  return release
}

/** The rename as the plugin host dispatches it: with the plugin's approval check and the call's signal. */
function renameAsPlugin(
  fixture: Fixture,
  title: string,
  call: { approved: () => boolean; signal: AbortSignal }
): Promise<unknown> {
  const context = {
    runtime: fixture.runtime,
    signal: call.signal,
    plugin: {
      key: 'probe',
      name: 'Probe',
      assertActive: () => {
        if (!call.approved()) {
          throw pluginHostCallRevoked()
        }
      }
    }
  }
  const params = setPaneTitle.params!.parse({ terminal: fixture.handleOf(PTY_A), title })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only runtime, signal and plugin.
  return Promise.resolve(setPaneTitle.handler(params, context as RpcContext))
}

const paneTitle = (fixture: Fixture) =>
  fixture.session().terminalLayoutsByTabId?.[TAB_ID]?.titlesByLeafId?.[LEAF_A]

describe('terminal.setPaneTitle for a plugin', () => {
  it('names the pane while the plugin stays approved and the call stands', async () => {
    const fixture = await setupMainOwnedWorkspace({ split: true })
    const release = holdDisk(fixture)
    const renamed = renameAsPlugin(fixture, ' Build ', {
      approved: () => true,
      signal: new AbortController().signal
    })
    release()
    await expect(renamed).resolves.toMatchObject({ paneTitle: { title: 'Build' } })
    expect(paneTitle(fixture)).toBe('Build')
  })

  it('refuses a rename whose plugin lost approval while it was queued', async () => {
    const fixture = await setupMainOwnedWorkspace({ split: true })
    const release = holdDisk(fixture)
    let approved = true
    const renamed = renameAsPlugin(fixture, 'Build', {
      approved: () => approved,
      signal: new AbortController().signal
    })
    approved = false
    release()
    await expect(renamed).rejects.toMatchObject({ code: 'consent_required' })
    expect(paneTitle(fixture)).toBeUndefined()
  })

  it('refuses a rename whose call was cancelled while it was queued', async () => {
    const fixture = await setupMainOwnedWorkspace({ split: true })
    const release = holdDisk(fixture)
    const call = new AbortController()
    const renamed = renameAsPlugin(fixture, 'Build', { approved: () => true, signal: call.signal })
    call.abort()
    release()
    await expect(renamed).rejects.toMatchObject({ name: 'AbortError' })
    expect(paneTitle(fixture)).toBeUndefined()
  })
})
