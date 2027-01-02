import { i18n } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { NativeChatComposerNotices } from './NativeChatComposerNotices'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { structuredAgentSessionStartFailureRowIdentity } from '#shared/agent-session/failures/structured-agent-session-start-failure-row-key'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import { useNativeChatStartFailureNotice } from '../../messages/notices/use-native-chat-start-failure-notice'
import { structuredSessionNotices } from '../../messages/notices/native-chat-structured-session-notices'
import { structuredAgentSessionReadFailureNotice } from '../../messages/notices/structured-agent-session-read-failure-notice'

// Captured retained-opening read refusal: history is absent while creation still owns Retry.
const refusal = {
  code: 'agent_session_identity_required',
  details: { reason: 'recordMissing' }
} as const

export const openingRetry = defineFixture({
  width: 720,
  render: () => (
    <div className="native-chat-appearance p-4">
      <NativeChatComposerNotices
        notices={structuredSessionNotices({
          launch: { lifecycle: 'visibility-unknown', failure: null, retry: () => {} },
          agentLabel: 'Codex',
          sessionError: structuredAgentSessionReadFailureNotice(refusal).text,
          readRefusal: refusal,
          composerError: null
        })}
      />
    </div>
  )
})

export const claudeSignIn = defineFixture({
  width: 720,
  render: () => (
    <div className="native-chat-appearance p-4">
      <NativeChatComposerNotices
        notices={structuredSessionNotices({
          launch: {
            lifecycle: 'failed',
            failure: {
              kind: 'refused',
              code: 'agent_session_operation_invalid',
              details: { reason: 'notSignedIn' }
            },
            retry: () => {}
          },
          agentLabel: 'Claude',
          sessionError: null,
          composerError: null,
          setup: { signIn: { signingIn: false, signIn: () => {} }, install: null }
        })}
      />
    </div>
  )
})

function cliInstall(agentLabel: string, phase: 'install' | 'recheck' = 'install') {
  return defineFixture({
    width: 720,
    render: () => (
      <div className="native-chat-appearance p-4">
        <NativeChatComposerNotices
          notices={structuredSessionNotices({
            launch: {
              lifecycle: 'failed',
              failure: {
                kind: 'refused',
                code: 'agent_session_operation_invalid',
                details: { reason: 'cliMissing' }
              },
              retry: () => {}
            },
            agentLabel,
            sessionError: null,
            composerError: null,
            setup: { signIn: null, install: { phase, busy: false, run: () => {} } }
          })}
        />
      </div>
    )
  })
}

export const codexInstall = cliInstall('Codex')
export const antigravityInstall = cliInstall('Antigravity')
export const antigravityInstallRecheck = cliInstall('Antigravity', 'recheck')

export const antigravitySignIn = defineFixture({
  width: 720,
  render: () => (
    <div className="native-chat-appearance p-4">
      <NativeChatComposerNotices
        notices={structuredSessionNotices({
          launch: {
            lifecycle: 'failed',
            failure: {
              kind: 'refused',
              code: 'agent_session_operation_invalid',
              details: { reason: 'notSignedIn' }
            },
            retry: () => {}
          },
          agentLabel: 'Antigravity',
          sessionError: null,
          composerError: null
        })}
      />
    </div>
  )
})

export const conversationInOtherFolder = defineFixture({
  width: 720,
  render: () => (
    <div className="native-chat-appearance p-4">
      <NativeChatComposerNotices
        notices={structuredSessionNotices({
          launch: {
            lifecycle: 'failed',
            failure: {
              kind: 'refused',
              code: 'agent_session_identity_required',
              details: { reason: 'transcriptUnreadable', otherFolder: true }
            },
            retry: () => {}
          },
          agentLabel: 'Claude',
          sessionError: null,
          composerError: null
        })}
      />
    </div>
  )
})

const TOO_OLD = {
  codex: { label: 'Codex', installedVersion: '0.130.0', minimumVersion: '0.136.0' },
  antigravity: { label: 'Antigravity', installedVersion: '1.5.2', minimumVersion: '1.5.5' }
} as const

function cliTooOld(
  phase: 'idle' | 'running' | 'failed',
  hostName = 'this computer',
  agent: keyof typeof TOO_OLD = 'codex'
) {
  const { label, installedVersion, minimumVersion } = TOO_OLD[agent]
  return defineFixture({
    width: 720,
    render: () => (
      <div className="native-chat-appearance p-4">
        <NativeChatComposerNotices
          notices={structuredSessionNotices({
            launch: {
              lifecycle: 'failed',
              failure: {
                kind: 'refused',
                code: 'agent_session_operation_invalid',
                details: { agentInstallation: { agent, installedVersion, minimumVersion } }
              },
              retry: () => {}
            },
            agentLabel: label,
            hostName,
            sessionError: null,
            composerError: null,
            setup: {
              signIn: null,
              install: null,
              update: {
                update: null,
                run:
                  phase === 'running'
                    ? { phase }
                    : phase === 'failed'
                      ? { phase, output: 'npm error code EACCES', finishedAt: 0 }
                      : null,
                start: async () => false,
                openFailure: () => {}
              }
            }
          })}
        />
      </div>
    )
  })
}

export const codexTooOldUpdate = cliTooOld('idle')
export const codexTooOldUpdating = cliTooOld('running')
export const codexTooOldUpdateFailed = cliTooOld('failed')
export const codexTooOldOnServer = cliTooOld('idle', 'Build server')
export const antigravityTooOldUpdate = cliTooOld('idle', 'this computer', 'antigravity')

function movedProject(width: number, hostListsIt = true) {
  return defineFixture({
    width,
    render: () => (
      <div className="native-chat-appearance p-4">
        <NativeChatComposerNotices
          notices={structuredSessionNotices({
            launch: { lifecycle: 'failed', failure: null, retry: () => {} },
            agentLabel: 'Claude',
            sessionError: null,
            composerError: null,
            movedProject: {
              chat: { distro: 'Ubuntu' },
              action: hostListsIt ? { label: 'New chat there', onClick: () => {} } : undefined
            }
          })}
        />
      </div>
    )
  })
}

export const movedProjectWide = movedProject(720)
export const movedProjectNarrow = movedProject(360)
export const movedProjectNotListed = movedProject(720, false)

function runWslAsHost(width: number, distro = 'Ubuntu') {
  return defineFixture({
    width,
    render: () => (
      <div className="native-chat-appearance p-4">
        <NativeChatComposerNotices
          notices={structuredSessionNotices({
            launch: { lifecycle: 'failed', failure: null, retry: () => {} },
            agentLabel: 'Claude',
            wslHostOffer: {
              distro,
              projectKind: 'repo',
              projectId: 'project',
              hostReady: false
            },
            sessionError: null,
            composerError: null
          })}
        />
      </div>
    )
  })
}

export const wslAsHost = runWslAsHost(720)
export const wslAsHostNarrow = runWslAsHost(352)
export const wslAsHostLongName = runWslAsHost(296, 'Ubuntu-24.04-Development-Workspace')

/** The line of a chat that was deleted on the other computer. */
function MovedChatCopy(): React.JSX.Element {
  const t = useTranslate()
  return (
    <NativeChatComposerNotices
      notices={[
        {
          key: 'chat-move',
          kind: 'move',
          text: t('components.native-chat.move.deleted', 'This chat was deleted on {{computer}}.', {
            computer: 'studio-server'
          }),
          action: {
            label: t('components.native-chat.move.continueInCopy', 'Continue in a copy'),
            wraps: true,
            onClick: () => {}
          }
        }
      ]}
    />
  )
}

export const movedChatCopyWide = defineFixture({ width: 720, render: () => <MovedChatCopy /> })
// The box of three panes side by side.
export const movedChatCopyNarrowFrench = defineFixture({
  width: 240,
  interact: async () => {
    await i18n.changeLanguage('fr')
  },
  render: () => (
    <div className="w-[172px]">
      <MovedChatCopy />
    </div>
  )
})

const startFailureRow: AgentJournalRenderItem = {
  itemId: agentJournalItemKey(structuredAgentSessionStartFailureRowIdentity('fixture')),
  revision: 0,
  sequence: 2,
  observedAt: 1,
  body: {
    kind: 'status',
    tone: 'error',
    ...agentSessionFailureWords(
      agentSessionFailureFact('startFailed', {
        detail: {
          text: 'Antigravity lost track of its models. Send your message again to restart it and continue this chat.',
          audience: 'person'
        }
      }),
      { surface: 'row', agentName: 'Antigravity' }
    )
  }
}
const nextMessage: AgentJournalRenderItem = {
  itemId: 'fixture-next-message',
  revision: 0,
  sequence: 3,
  observedAt: 2,
  body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Try again' }] }
}
const NO_SUBMISSIONS: readonly AgentJournalSubmission[] = []
const fixtureHost = { hostLabel: null, remoteHost: false }

function StartFailure({
  items,
  phase = null
}: {
  items: readonly AgentJournalRenderItem[]
  phase?: 'starting' | 'ready' | null
}) {
  const notice = useNativeChatStartFailureNotice({
    live: { items, submissions: NO_SUBMISSIONS },
    phase,
    agentName: 'Antigravity',
    host: fixtureHost
  })
  return (
    <div className="native-chat-appearance p-4">
      <NativeChatComposerNotices notices={notice ? [notice] : []} />
    </div>
  )
}

export const startFailure = defineFixture({
  width: 720,
  render: () => <StartFailure items={[startFailureRow]} />
})

export const startFailureNarrow = defineFixture({
  width: 320,
  render: () => <StartFailure items={[startFailureRow]} />,
  interact: async (frame) => {
    frame.querySelector<HTMLElement>('button[aria-expanded]')?.click()
  }
})

/** The next message went through, so nothing is left to say. */
export const startFailureRecovered = defineFixture({
  width: 720,
  render: () => <StartFailure items={[startFailureRow, nextMessage]} />
})
