import { defineFixture } from '../../../component-fixtures/component-fixture'
import { stubBots } from '../../../component-fixtures/fixture-bots'
import type { Bot } from '#shared/bot-types'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { NativeChatVisualOwnerContext } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import {
  NativeChatHostSetupContext,
  type NativeChatHostSetup
} from '../../native-chat/host-access/native-chat-host-setup'
import { NativeChatNoticeRow } from '../../native-chat/messages/notices/NativeChatNoticeRow'

const HOME_BOT: Bot = {
  id: 'atlas',
  name: 'Atlas',
  hostId: 'local',
  folder: 'atlas',
  folderWorkspaceId: 'fw-atlas',
  agent: 'codex',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'atlas-home',
  createdAt: 1,
  updatedAt: 1
}

const HOME_OWNER = {
  target: { kind: 'local' as const },
  sessionId: 'atlas-home',
  worktreeId: folderWorkspaceKey('fw-atlas')
}

const ROW_ID = 'atlas-safety-stop'

// The real resolved check: a defined row id inside the transcript's unresolved set.
const SETUP: NativeChatHostSetup = {
  signIn: null,
  install: null,
  host: { kind: 'local' },
  unresolvedFailureRows: new Set([ROW_ID])
}

function safetyStopFixture(owner: typeof HOME_OWNER, bot: Bot) {
  return defineFixture({
    width: 440,
    setup: () => stubBots([bot]),
    render: () => (
      <ConfirmationDialogProvider>
        <NativeChatVisualOwnerContext.Provider value={owner}>
          <NativeChatHostSetupContext.Provider value={SETUP}>
            <div className="native-chat-appearance p-4">
              <NativeChatNoticeRow
                agentName="Codex"
                messageId={ROW_ID}
                block={{
                  type: 'text',
                  tone: 'failure',
                  ...agentSessionFailureWords(agentSessionFailureFact('providerSafetyStopped'), {
                    agentName: 'Codex',
                    surface: 'row'
                  })
                }}
              />
            </div>
          </NativeChatHostSetupContext.Provider>
        </NativeChatVisualOwnerContext.Provider>
      </ConfirmationDialogProvider>
    )
  })
}

export const botHomeSafetyStopRecovery = safetyStopFixture(HOME_OWNER, HOME_BOT)

// The teammate's Home in the owner's window: same notice, but the reset would act on the
// owner's Home, so no recovery action renders.
const TEAMMATE_HOME_BOT: Bot = {
  ...HOME_BOT,
  shares: [
    {
      kind: 'account',
      shareId: 'share-mate',
      accountId: 'acct-mate',
      name: 'Maya',
      email: 'maya@example.com',
      addedAt: 1,
      homeSessionId: 'mate-home'
    }
  ]
}

export const teammateHomeSafetyStopHidden = safetyStopFixture(
  { ...HOME_OWNER, sessionId: 'mate-home' },
  TEAMMATE_HOME_BOT
)
