// Anyone on a shared agent watches anyone's tab list in its Home, live. Watching writes nothing to any
// list, any device's focus or the owner's read marks; closing a tab in a watched list is its one write.
// Through the real dispatcher, runtime, chat host and record store.
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { TabListPerson } from './teammate-rules'
import { personWorkspaceKey } from '../../../shared/workspace/identity/person-workspace-key'
import { chatTabCommandsSettled } from '../../runtime/terminal/layout/session-layout-apply.test-fixture'
import {
  C,
  O,
  OTHER,
  rig,
  sessions,
  settleTeammateRig,
  TEAMMATE
} from './teammate-tabs.test-support'
import { startTerminalsOnTheHost } from './teammate-terminals.test-support'

afterEach(settleTeammateRig)

const MATE = { accountId: TEAMMATE.accountId }

type Rig = Awaited<ReturnType<typeof rig>>

/** A watched read or close of `person`'s list; refused with no list to answer from. */
const watched = (r: Rig, method: string, person: TabListPerson) =>
  r.send('mate-desk', method, {
    worktree: `id:${r.workspace}`,
    tabId: `agent-session:${O}`,
    reason: 'user',
    person
  })
const REFUSED = { ok: false, error: { message: 'unknown_tab_list_person' } }

it('refuses to read or close the list of someone the agent isn’t shared with', async () => {
  const r = await rig()
  await r.reveal('owner-desk', O)
  const owner = await r.ownerView()
  for (const method of ['session.tabs.list', 'session.tabs.close']) {
    expect(await watched(r, method, { accountId: 'usr_stranger' })).toMatchObject(REFUSED)
  }
  await chatTabCommandsSettled()
  expect(await r.ownerView()).toBe(owner)
})

it('refuses the list of someone who declined the share', async () => {
  const r = await rig()
  const bot = r.runtime.bots.list()[0]!
  r.profile.saveBot({
    ...bot,
    shares: bot.shares?.map((share) =>
      share.kind === 'account' && share.accountId === OTHER.accountId
        ? { ...share, declinedAt: 2 }
        : share
    )
  })
  expect(await watched(r, 'session.tabs.list', { accountId: OTHER.accountId })).toMatchObject(
    REFUSED
  )
  expect(await watched(r, 'session.tabs.list', MATE)).toMatchObject({ ok: true })
})

describe('another person’s chats in a watched list', () => {
  it('keeps teammates scoped to their own workspace and refuses targeting another teammate or the owner', async () => {
    const r = await rig()
    startTerminalsOnTheHost(r)
    await r.reveal('owner-desk', O)
    await r.reveal('other-desk', C)
    const homeDir = r.profile.getFolderWorkspace(r.folderId)!.folderPath
    await writeFile(join(homeDir, 'notes.md'), '# hello\n')
    const ownerBefore = await r.ownerView()
    const otherBefore = sessions(await r.list('other-desk'))
    const worktree = `id:${r.workspace}`
    const otherKey = personWorkspaceKey({ folderWorkspaceId: r.folderId, ...OTHER })

    for (const target of [{ accountId: OTHER.accountId }, 'owner' as const]) {
      expect(
        await r.send('mate-desk', 'session.tabs.createTerminal', { worktree, person: target })
      ).toMatchObject({ ok: false, error: { code: 'forbidden' } })
      expect(
        await r.send('mate-desk', 'session.tabs.openFile', {
          worktree,
          person: target,
          relativePath: 'notes.md'
        })
      ).toMatchObject({ ok: false, error: { code: 'forbidden' } })
      expect(
        await r.send('mate-desk', 'session.tabs.setTabProps', {
          worktree,
          person: target,
          tabId: `agent-session:${C}`,
          customTitle: 'Hijacked'
        })
      ).toMatchObject({ ok: false, error: { code: 'forbidden' } })
      expect(
        await r.send('mate-desk', 'session.tabs.move', {
          worktree,
          person: target,
          kind: 'reorder',
          tabId: `agent-session:${C}`,
          targetGroupId: 'g-1',
          tabOrder: [`agent-session:${C}`]
        })
      ).toMatchObject({ ok: false, error: { code: 'forbidden' } })
      expect(
        await r.send('mate-desk', 'session.tabs.activate', {
          worktree,
          person: target,
          tabId: `agent-session:${C}`,
          navigation: 'caller'
        })
      ).toMatchObject({ ok: false, error: { code: 'forbidden' } })
      expect(
        await r.send('mate-desk', 'session.tabs.updatePaneLayout', {
          worktree,
          person: target,
          tabId: `agent-session:${C}`,
          root: null
        })
      ).toMatchObject({ ok: false, error: { code: 'forbidden' } })
      expect(
        await r.send('mate-desk', 'session.tabs.movePaneToNewTab', {
          worktree,
          person: target,
          sourceTabId: 'tab-1',
          targetTabId: 'tab-2',
          leafId: 'leaf-1'
        })
      ).toMatchObject({ ok: false, error: { code: 'forbidden' } })
    }

    // Also refuse raw `id:person:...` smuggling without `params.person`.
    expect(
      await r.send('mate-desk', 'session.tabs.setTabProps', {
        worktree: `id:${otherKey}`,
        tabId: `agent-session:${C}`,
        customTitle: 'Smuggled'
      })
    ).toMatchObject({ ok: false, error: { code: 'forbidden' } })

    await chatTabCommandsSettled()
    expect(await r.ownerView()).toBe(ownerBefore)
    expect(sessions(await r.list('other-desk'))).toEqual(otherBefore)
  })
})
