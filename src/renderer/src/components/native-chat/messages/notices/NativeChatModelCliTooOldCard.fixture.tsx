import { useMemo, useState } from 'react'
import { useAppStore } from '@/store/index'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { AgentCliUpdateHost } from '#shared/agent-launch/installation/agent-cli-update-runs'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import type { AgentSessionCliTooOld } from '#shared/agent-session/failures/agent-session-failure-details'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import type { NativeChatTextBlock } from '#shared/native-chat/native-chat-types'
import { NativeChatHostSetupContext } from '../../host-access/native-chat-host-setup'
import { NativeChatNoticeRow } from './NativeChatNoticeRow'

function CliTooOldNotice({
  tooOld,
  host,
  backgroundWork = false
}: {
  tooOld: AgentSessionCliTooOld
  host?: Partial<AgentCliUpdateHost>
  backgroundWork?: boolean
}): React.JSX.Element {
  useState(() =>
    useAppStore.setState({
      agentCliUpdates: new Map([['', { updates: [], runs: {}, ...host }]]),
      checkAgentCliUpdatesOnOpen: async () => {}
    })
  )
  const agentName = tooOld.agent === 'codex' ? 'Codex' : 'Claude'
  const fact = agentSessionFailureFact('modelUnavailable', { cliTooOld: tooOld })
  const block: NativeChatTextBlock = {
    type: 'text',
    tone: 'error',
    ...agentSessionFailureWords(fact, { agentName, surface: 'row' })
  }
  const setup = useMemo(
    () => ({ signIn: null, install: null, host: { kind: 'local' as const }, backgroundWork }),
    [backgroundWork]
  )
  return (
    <NativeChatHostSetupContext.Provider value={setup}>
      <div className="native-chat-appearance bg-chat-pane p-4">
        <NativeChatNoticeRow block={block} agentName={agentName} />
      </div>
    </NativeChatHostSetupContext.Provider>
  )
}

const CLAUDE_TOO_OLD = { model: 'Opus 5.5', agent: 'claude', minVersion: '2.1.280' } as const
const CODEX_TOO_OLD = { model: 'GPT-6.3 Astra', agent: 'codex' } as const
const CODEX_UPDATE = {
  agent: 'codex',
  installedVersion: '0.170.0',
  latestVersion: '0.177.0',
  command: 'npm install -g @openai/codex',
  runnable: true
} as const

export const managed = defineFixture({
  width: 600,
  render: () => <CliTooOldNotice tooOld={{ model: 'Opus 5.5' }} />
})

export const claude = defineFixture({
  width: 600,
  render: () => (
    <CliTooOldNotice
      tooOld={CLAUDE_TOO_OLD}
      host={{
        updates: [
          {
            agent: 'claude',
            installedVersion: '2.1.278',
            latestVersion: '2.1.354',
            command: 'claude update',
            runnable: true
          }
        ]
      }}
    />
  )
})

export const codex = defineFixture({
  width: 600,
  render: () => <CliTooOldNotice tooOld={CODEX_TOO_OLD} host={{ updates: [CODEX_UPDATE] }} />
})

export const codexFailed = defineFixture({
  width: 600,
  render: () => (
    <CliTooOldNotice
      tooOld={CODEX_TOO_OLD}
      host={{
        updates: [CODEX_UPDATE],
        runs: { codex: { phase: 'failed', output: 'network error', finishedAt: 0 } }
      }}
    />
  )
})

export const noUpdate = defineFixture({
  width: 600,
  render: () => <CliTooOldNotice tooOld={CODEX_TOO_OLD} />
})

export const updated = defineFixture({
  width: 600,
  render: () => <CliTooOldNotice tooOld={CLAUDE_TOO_OLD} host={{ updated: { claude: true } }} />
})

export const updatedBusy = defineFixture({
  width: 600,
  render: () => (
    <CliTooOldNotice tooOld={CLAUDE_TOO_OLD} host={{ updated: { claude: true } }} backgroundWork />
  )
})
