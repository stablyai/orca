// Contract: a plugin's queued pane rename commits only if the plugin is still approved when it commits.
import { describe, expect, it, vi } from 'vitest'
import {
  LEAF_A,
  PTY_A,
  TAB_ID,
  setupMainOwnedWorkspace
} from '../../terminal/layout/main-owned-workspace-runtime-fixture'
import { pluginHostCallRevoked } from '../../../plugins/workers/host-api/plugin-host-call-scope'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

/** Holds an earlier durable write on its way to disk until `release`, so later writes queue behind it. */
function holdDisk(fixture: Awaited<ReturnType<typeof setupMainOwnedWorkspace>>) {
  const store = fixture.runtime.requireStore()
  let release!: () => void
  const disk = new Promise<void>((resolve) => (release = resolve))
  Object.assign(store, { flushPendingOrThrowAsync: () => disk })
  void store.runDurableMutation!(() => ({ value: true, persist: true }))
  return release
}

const paneTitle = (fixture: Awaited<ReturnType<typeof setupMainOwnedWorkspace>>) =>
  fixture.session().terminalLayoutsByTabId?.[TAB_ID]?.titlesByLeafId?.[LEAF_A]

describe('terminal.setPaneTitle for a plugin', () => {
  it('names the pane while the plugin stays approved', async () => {
    const fixture = await setupMainOwnedWorkspace({ split: true })
    const release = holdDisk(fixture)
    const renamed = fixture.runtime.setPaneTitle(fixture.handleOf(PTY_A), ' Build ', () => {})
    release()
    await expect(renamed).resolves.toMatchObject({ title: 'Build' })
    expect(paneTitle(fixture)).toBe('Build')
  })

  it('refuses a rename whose plugin lost approval while it was queued', async () => {
    const fixture = await setupMainOwnedWorkspace({ split: true })
    const release = holdDisk(fixture)
    let approved = true
    const renamed = fixture.runtime.setPaneTitle(fixture.handleOf(PTY_A), 'Build', () => {
      if (!approved) {
        throw pluginHostCallRevoked()
      }
    })
    approved = false
    release()
    await expect(renamed).rejects.toMatchObject({ code: 'consent_required' })
    expect(paneTitle(fixture)).toBeUndefined()
  })
})
