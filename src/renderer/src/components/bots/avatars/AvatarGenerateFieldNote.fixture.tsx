import { defineFixture } from '../../../component-fixtures/component-fixture'
import { AvatarGenerateAgentMenu } from './AvatarGenerateFieldNote'
import type { AvatarImageAgentStatus } from '../../../../../shared/avatar-generation/avatar-generation-contract'

const agentMenu = (
  agent: 'codex' | 'antigravity',
  agents: readonly AvatarImageAgentStatus[]
): React.JSX.Element => (
  <AvatarGenerateAgentMenu
    agent={agent}
    agents={agents}
    checking={agent === 'antigravity'}
    disabled={false}
    onSelectAgent={() => {}}
    onSignIn={() => {}}
  />
)

const CHECKING: readonly AvatarImageAgentStatus[] = [
  { agent: 'codex', status: 'ready' },
  { agent: 'grok', status: 'ready' },
  { agent: 'antigravity', status: 'checking' }
]

// Long enough for the held-back label to show.
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 400))

export const antigravityChecking = defineFixture({
  width: 260,
  render: () => (
    <div className="flex h-36 flex-col items-start">{agentMenu('codex', CHECKING)}</div>
  ),
  interact: async (frame) => {
    frame
      .querySelector('button')
      ?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
    await settle()
  }
})

export const antigravityCheckingSelected = defineFixture({
  width: 260,
  render: () => (
    <div className="flex flex-col items-start gap-2">
      {agentMenu('antigravity', CHECKING)}
      {agentMenu('antigravity', [{ agent: 'antigravity', status: 'checking' }])}
    </div>
  ),
  interact: settle
})
