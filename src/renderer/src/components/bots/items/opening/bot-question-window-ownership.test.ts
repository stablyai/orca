import { afterEach, expect, it, vi } from 'vitest'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import {
  workspaceIdentityOf,
  type WorkspaceSplitWindow
} from '#shared/window-ownership/window-claims'
import { questionHomeOwned, questionOwnedElsewhere } from './bot-question-destination'

const home = 'folder:home'

/** For each window: does it jump itself, or send the jump to another window? */
function jumpsOf(split: WorkspaceSplitWindow): Record<string, string> {
  const id = workspaceIdentityOf('local', home)
  setWindowOwnershipSnapshot(
    {
      claims: [
        {
          windowKey: 'tab-window',
          claims: [{ kind: 'group', hostId: 'local', workspaceKey: home, groupId: 'group' }]
        }
      ],
      ownerByWorkspace: { [id]: 'bot-window' },
      splitByWorkspace: { [id]: [split] }
    },
    { hydrated: true }
  )
  const seen: Record<string, string> = {}
  for (const [windowKey, windowKind] of [
    ['main', 'main'],
    ['bot-window', 'bot'],
    ['tab-window', 'tab']
  ]) {
    vi.stubGlobal('window', { api: { ownership: { windowKey, windowKind, openBot: () => {} } } })
    const here = questionHomeOwned(useAppStore.getState(), home, LOCAL_EXECUTION_HOST_ID, 'chat')
    const elsewhere = questionOwnedElsewhere(home, LOCAL_EXECUTION_HOST_ID, 'chat')
    seen[windowKey] = `${here ? 'here' : ''}${elsewhere ? 'elsewhere' : ''}` || 'hidden'
  }
  return seen
}

afterEach(() => {
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: false })
  vi.unstubAllGlobals()
})

it('gives a reopened detached chat to exactly one window, and to none while its owner is unknown', () => {
  const tabIds = ['agent-chat-tab-v1-reopened']
  expect(jumpsOf({ windowKey: 'tab-window', tabIds, agentSessionIds: ['chat'] })).toEqual({
    main: 'elsewhere',
    'bot-window': 'elsewhere',
    'tab-window': 'here'
  })
  const unknown = jumpsOf({ windowKey: 'tab-window', tabIds })
  expect([unknown.main, unknown['bot-window']]).toEqual(['hidden', 'hidden'])
})
