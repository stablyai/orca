import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { fixture } from '../profile-writing/profile-state-delayed-authority-fixture'
import {
  chatCloseFenceRevoked,
  holdChatCloseFence
} from '../../../runtime/agent-session/agent-session-publication-fence'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

async function store() {
  const appDir = mkdtempSync(join(tmpdir(), 'orca-chat-close-fence-'))
  dirs.push(appDir)
  installFakeAppEnvironment({ getPath: () => appDir })
  return (await fixture()).store
}

describe('desktop session writes and pending chat closes', () => {
  it('revokes a pending close write when the window saves a focus, pin or tab pick', async () => {
    const s = await store()
    const held = holdChatCloseFence()
    s.setWorkspaceSession({ ...s.getWorkspaceSession(), activeTabId: 'tab-picked' })
    expect(chatCloseFenceRevoked(held.fence)).toBe(true)
    held.release()
  })

  it('revokes it for a patch as well', async () => {
    const s = await store()
    const held = holdChatCloseFence()
    s.patchWorkspaceSession({ activeTabId: 'tab-picked' })
    expect(chatCloseFenceRevoked(held.fence)).toBe(true)
    held.release()
  })
})
