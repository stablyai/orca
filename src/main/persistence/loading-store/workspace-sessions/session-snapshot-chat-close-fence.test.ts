import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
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

type Store = Awaited<ReturnType<typeof fixture>>['store']

async function store() {
  const appDir = mkdtempSync(join(tmpdir(), 'orca-chat-close-fence-'))
  dirs.push(appDir)
  installFakeAppEnvironment({ getPath: () => appDir })
  return (await fixture()).store
}

it.each([
  ['set', (s: Store) => s.setWorkspaceSession({ ...s.getWorkspaceSession(), activeTabId: 'tab' })],
  ['patch', (s: Store) => s.patchWorkspaceSession({ activeTabId: 'tab' })]
])('revokes a pending chat close when the window saves a session %s', async (_, save) => {
  const s = await store()
  const held = holdChatCloseFence()
  save(s)
  expect(chatCloseFenceRevoked(held.fence)).toBe(true)
  held.release()
})

it('revokes a pending chat close for a pin command, not for a rename', async () => {
  const s = await store()
  const held = holdChatCloseFence()
  await s.applyLayoutCommand({
    type: 'renameTab',
    workspace: 'w',
    tabId: 'tab',
    kind: 'custom',
    title: 'x'
  })
  expect(chatCloseFenceRevoked(held.fence)).toBe(false)
  await s.applyLayoutCommand({ type: 'setTabProps', workspace: 'w', tabId: 'tab', isPinned: true })
  expect(chatCloseFenceRevoked(held.fence)).toBe(true)
  held.release()
})
