import { useState } from 'react'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { stubBots } from '../../component-fixtures/fixture-bots'
import type { Bot } from '../../../../shared/bot-types'
import { botGroupRoom, type BotGroup } from '../../../../shared/bots/bot-group'
import { BotGroupReplyPicker } from './BotGroupReplyPicker'

// Anonymous snapshots captured from the real SQLite group store and production mutation entry points.
// The earlier group-wide setter changed both rooms; the room setter changes only Cases.
const initial: BotGroup = {
  id: 'release-group',
  name: 'Release',
  hostId: 'local',
  revision: 1,
  folder: '/work/release',
  folderWorkspaceId: 'release-home',
  createdAt: 1,
  members: [
    {
      botId: 'code',
      sessionId: 'bot-group-member-main-code'
    },
    {
      botId: 'qa',
      sessionId: 'bot-group-member-main-qa'
    }
  ],
  replyMode: {
    kind: 'bot',
    botId: 'code'
  },
  threads: [
    {
      id: 'cases',
      title: 'Cases',
      createdAt: 2,
      members: [
        {
          botId: 'code',
          sessionId: 'bot-group-member-cases-code'
        },
        {
          botId: 'qa',
          sessionId: 'bot-group-member-cases-qa'
        }
      ]
    },
    {
      id: 'code-thread',
      title: 'Code',
      createdAt: 3,
      members: [
        {
          botId: 'code',
          sessionId: 'bot-group-member-code-thread-code'
        },
        {
          botId: 'qa',
          sessionId: 'bot-group-member-code-thread-qa'
        }
      ]
    }
  ]
}

const before: BotGroup = {
  id: 'release-group',
  name: 'Release',
  hostId: 'local',
  revision: 2,
  folder: '/work/release',
  folderWorkspaceId: 'release-home',
  createdAt: 1,
  members: [
    {
      botId: 'code',
      sessionId: 'bot-group-member-main-code'
    },
    {
      botId: 'qa',
      sessionId: 'bot-group-member-main-qa'
    }
  ],
  threads: [
    {
      id: 'cases',
      createdAt: 2,
      members: [
        {
          botId: 'code',
          sessionId: 'bot-group-member-cases-code'
        },
        {
          botId: 'qa',
          sessionId: 'bot-group-member-cases-qa'
        }
      ],
      title: 'Cases'
    },
    {
      id: 'code-thread',
      createdAt: 3,
      members: [
        {
          botId: 'code',
          sessionId: 'bot-group-member-code-thread-code'
        },
        {
          botId: 'qa',
          sessionId: 'bot-group-member-code-thread-qa'
        }
      ],
      title: 'Code'
    }
  ],
  replyMode: {
    kind: 'bot',
    botId: 'qa'
  }
}

const after: BotGroup = {
  id: 'release-group',
  name: 'Release',
  hostId: 'local',
  revision: 2,
  folder: '/work/release',
  folderWorkspaceId: 'release-home',
  createdAt: 1,
  members: [
    {
      botId: 'code',
      sessionId: 'bot-group-member-main-code'
    },
    {
      botId: 'qa',
      sessionId: 'bot-group-member-main-qa'
    }
  ],
  threads: [
    {
      id: 'cases',
      createdAt: 2,
      members: [
        {
          botId: 'code',
          sessionId: 'bot-group-member-cases-code'
        },
        {
          botId: 'qa',
          sessionId: 'bot-group-member-cases-qa'
        }
      ],
      replyMode: {
        kind: 'bot',
        botId: 'qa'
      },
      title: 'Cases'
    },
    {
      id: 'code-thread',
      createdAt: 3,
      members: [
        {
          botId: 'code',
          sessionId: 'bot-group-member-code-thread-code'
        },
        {
          botId: 'qa',
          sessionId: 'bot-group-member-code-thread-qa'
        }
      ],
      title: 'Code'
    }
  ],
  replyMode: {
    kind: 'bot',
    botId: 'code'
  }
}

const bots: Bot[] = ['code', 'qa'].map((id) => ({
  id,
  name: id === 'code' ? 'Code' : 'QA',
  hostId: 'local',
  folder: `/work/${id}`,
  folderWorkspaceId: `${id}-home`,
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: null,
  createdAt: 1,
  updatedAt: 1
}))

function Rooms({ snapshot }: { snapshot: BotGroup }): React.JSX.Element {
  const [group, setGroup] = useState(snapshot)
  return (
    <div className="space-y-4 bg-background p-4" data-group-revision={group.revision}>
      {group.threads?.map((thread) => (
        <section
          key={thread.id}
          className="space-y-2 rounded-lg border p-3"
          data-thread={thread.id}
        >
          <h2 className="text-sm font-semibold">{thread.title}</h2>
          <BotGroupReplyPicker
            group={botGroupRoom(group, thread.id)}
            threadId={thread.id}
            draft=""
            onChange={setGroup}
          />
        </section>
      ))}
    </div>
  )
}

function setup(): void {
  document.documentElement.removeAttribute('data-thread-replies-call')
  stubBots(bots, undefined, {
    results: { 'bots.groups.setReplies': { group: after } },
    record: (call) => {
      if (call.method === 'bots.groups.setReplies') {
        document.documentElement.setAttribute('data-thread-replies-call', JSON.stringify(call))
      }
    }
  })
}

export const groupWide = defineFixture({
  width: 460,
  setup,
  render: () => <Rooms snapshot={before} />
})
export const perThread = defineFixture({
  width: 460,
  setup,
  render: () => <Rooms snapshot={after} />
})
export const chooseReplies = defineFixture({
  width: 460,
  setup,
  render: () => <Rooms snapshot={initial} />
})
