import { useState } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { Bot } from '../../../../../shared/bot-types'
import { applyBotUpdates } from '../../../../../shared/rpc-contract/bots-params'
import { BotHandleSetting } from './BotHandleSetting'

const legacy: Bot = {
  id: 'lingxi',
  name: '灵犀',
  folder: 'bot-5',
  folderWorkspaceId: 'fw-lingxi',
  hostId: 'local',
  agent: 'codex',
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
}

function Editor({ initial }: { initial: Bot }): React.JSX.Element {
  const [bot, setBot] = useState(initial)
  return (
    <BotHandleSetting
      bot={bot}
      update={async (updates) => {
        const saved = applyBotUpdates(bot, updates)
        setBot(saved)
        return saved
      }}
    />
  )
}

export const fallback = defineFixture({ width: 360, render: () => <Editor initial={legacy} /> })
export const custom = defineFixture({
  width: 520,
  render: () => <Editor initial={{ ...legacy, handle: 'lingxi-secretary' }} />
})
