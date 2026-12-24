// A workspace teammate's own Activity marks follow their panes exactly as the owner's do: through each
// pane-key rewrite (load remap, leaf move, chat read-mark move), a teammate slot holding the owner's
// marks comes out equal to the owner's.
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { expect, it } from 'vitest'
import { chatPaneKey } from '../../../shared/agent-session/view/structured-agent-session-projection'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import { makePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import { rekeyPaneProfileRecords } from '../terminal-topology/pane-moves/terminal-leaf-move'
import { moveChatReadMarksAtLoad } from './chat-read-mark-move-at-load'
import { remapActivityMarkPaneKeys } from './pane-key-remapping'

const MATE = 'acct-mate'

/** The owner's three records, and the teammate's slot holding the same. */
function withMarks(ui: PersistedState['ui'], key: string): PersistedState['ui'] {
  const marks = {
    acknowledgedAgentsByPaneKey: { [key]: 200 },
    activityClearedAtByPaneKey: { [key]: 400 },
    manuallyUnreadTurnsByPaneKey: { [key]: 600 }
  }
  return { ...ui, ...marks, teammateActivityMarks: { [MATE]: marks } }
}

function expectTeammateFollowedOwner(ui: PersistedState['ui'] | undefined, from: string) {
  const owners = {
    acknowledgedAgentsByPaneKey: ui?.acknowledgedAgentsByPaneKey,
    activityClearedAtByPaneKey: ui?.activityClearedAtByPaneKey,
    manuallyUnreadTurnsByPaneKey: ui?.manuallyUnreadTurnsByPaneKey
  }
  expect(owners.acknowledgedAgentsByPaneKey).not.toHaveProperty(from)
  expect(ui?.teammateActivityMarks?.[MATE]).toEqual(owners)
}

it('remaps a teammate’s pane keys at load as it remaps the owner’s', () => {
  const leaf = randomUUID()
  const ui = withMarks(getDefaultPersistedState(tmpdir()).ui, 'tab-a:1')
  const remapped = remapActivityMarkPaneKeys(ui, new Map([['tab-a', new Map([['1', leaf]])]]))
  expect(remapped?.acknowledgedAgentsByPaneKey).toEqual({ [makePaneKey('tab-a', leaf)]: 200 })
  expectTeammateFollowedOwner(remapped, 'tab-a:1')
})

it('moves a teammate’s marks with a moved leaf as it moves the owner’s', () => {
  const leaf = randomUUID()
  const from = makePaneKey('tab-a', leaf)
  const state = {
    ui: withMarks(getDefaultPersistedState(tmpdir()).ui, from),
    sshRemotePtyLeases: []
  }
  const { ui } = rekeyPaneProfileRecords(
    state,
    { tabId: 'tab-a', leafId: leaf },
    { tabId: 'tab-b', leafId: leaf }
  )
  expect(ui?.acknowledgedAgentsByPaneKey).toEqual({ [makePaneKey('tab-b', leaf)]: 200 })
  expectTeammateFollowedOwner(ui, from)
})

it('moves a teammate’s saved chat tab marks to the chat as it moves the owner’s', () => {
  const sessionId = 'session-2'
  const conversation = chatPaneKey(sessionId)
  const tabKey = `agent-chat-tab-v1-abc:${conversation.split(':').at(-1)}`
  const state = getDefaultPersistedState(tmpdir())
  const worktree = 'repo::/a'
  state.workspaceSession = {
    ...state.workspaceSession,
    unifiedTabs: {
      [worktree]: [
        {
          id: 'agent-chat-tab-v1-abc',
          entityId: sessionId,
          groupId: 'g',
          worktreeId: worktree,
          contentType: 'agent-session',
          label: 'Chat',
          customLabel: null,
          color: null,
          sortOrder: 0,
          createdAt: 0
        }
      ]
    }
  }
  state.ui = withMarks(state.ui, tabKey)
  const { ui } = moveChatReadMarksAtLoad(state)
  expect(ui.acknowledgedAgentsByPaneKey).toEqual({ [conversation]: 200 })
  expectTeammateFollowedOwner(ui, tabKey)
})

it('leaves a malformed teammate slot as it is instead of failing the remap', () => {
  const leaf = randomUUID()
  const ui = withMarks(getDefaultPersistedState(tmpdir()).ui, 'tab-a:1')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a hand-edited profile's null slot, which the type rules out.
  const broken = {
    ...ui,
    teammateActivityMarks: { ...ui.teammateActivityMarks, gone: null }
  } as never
  const remapped = remapActivityMarkPaneKeys(broken, new Map([['tab-a', new Map([['1', leaf]])]]))
  expect(remapped?.teammateActivityMarks?.gone).toBeNull()
  expectTeammateFollowedOwner(remapped, 'tab-a:1')
})
