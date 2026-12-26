import { defineFixture } from '../../../component-fixtures/component-fixture'
import { NATIVE_CHAT_APPEARANCE_ROOT_CLASS } from '../appearance/native-chat-appearance-style'
import { NativeChatComposerNotices } from '../composer/controls/NativeChatComposerNotices'
import { structuredSessionNotices } from '../messages/notices/native-chat-structured-session-notices'
import { NativeChatHostSetupContext, type NativeChatHostSetup } from './native-chat-host-setup'
import { NativeChatTranscriptSignInNotice } from './NativeChatSignInRow'
import { NativeChatNoticeRow } from '../messages/notices/NativeChatNoticeRow'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import type { AgentSessionAccountKind } from '../../../../../shared/agent-session/failures/agent-session-availability'

const RAN_ON_ANOTHER_ACCOUNT = [false, true].map((signedIn): NativeChatHostSetup => ({
  signIn: { signingIn: false, signedIn, signIn: () => {} },
  install: null,
  host: { kind: 'local' },
  signInAccountLabel: 'Work',
  nextAccountLabel: 'Personal'
}))

function Composer({
  agentLabel,
  reason = 'notSignedIn',
  account,
  setup
}: {
  agentLabel: string
  reason?: 'notSignedIn' | 'claudeBotAccountUnavailable'
  account?: AgentSessionAccountKind
  setup: NativeChatHostSetup
}) {
  return (
    <NativeChatComposerNotices
      notices={structuredSessionNotices({
        launch: {
          lifecycle: 'failed',
          failure: {
            kind: 'refused',
            code: 'agent_session_operation_invalid',
            details: { reason, ...(account ? { account } : {}) }
          },
          retry: () => {}
        },
        agentLabel,
        sessionError: null,
        composerError: null,
        setup
      })}
    />
  )
}

function NamedAccountNotices() {
  const managedBase: NativeChatHostSetup = {
    signIn: { signingIn: false, signedIn: false, signIn: () => {} },
    install: null,
    host: { kind: 'local' }
  }
  return (
    <div className={`${NATIVE_CHAT_APPEARANCE_ROOT_CLASS} space-y-5 p-3`}>
      <section className="space-y-2">
        <h3 className="text-2xs font-semibold tracking-wide text-muted-foreground uppercase">
          Named host · Claude not signed in on Local Windows
        </h3>
        <Composer
          agentLabel="Claude"
          account="system"
          setup={{
            ...managedBase,
            signIn: {
              signingIn: false,
              signedIn: false,
              signIn: () => {},
              loginCommand: 'claude /login'
            },
            hostLabel: 'Local Windows'
          }}
        />
      </section>
      <section className="space-y-2">
        <h3 className="text-2xs font-semibold tracking-wide text-muted-foreground uppercase">
          Named account · Claude not signed in
        </h3>
        <Composer
          agentLabel="Claude"
          account="managed"
          setup={{ ...managedBase, signInAccountLabel: 'Work' }}
        />
      </section>
      <section className="space-y-2">
        <h3 className="text-2xs font-semibold tracking-wide text-muted-foreground uppercase">
          Transcript · turn ran on another account, then signed in
        </h3>
        {RAN_ON_ANOTHER_ACCOUNT.map((setup) => (
          <NativeChatHostSetupContext.Provider key={String(setup.signIn?.signedIn)} value={setup}>
            <NativeChatTranscriptSignInNotice
              agentName="Claude"
              account="managed"
              fallback={() => null}
            />
          </NativeChatHostSetupContext.Provider>
        ))}
      </section>
      <section className="space-y-2">
        <h3 className="text-2xs font-semibold tracking-wide text-muted-foreground uppercase">
          Auto-switched · Codex managed account
        </h3>
        <Composer
          agentLabel="Codex"
          account="managed"
          setup={{
            ...managedBase,
            signInAccountLabel: 'Backup',
            switchedToSignInAccount: true
          }}
        />
      </section>
      <section className="space-y-2">
        <h3 className="text-2xs font-semibold tracking-wide text-muted-foreground uppercase">
          Auto-switched · Antigravity vault account
        </h3>
        <Composer
          agentLabel="Antigravity"
          setup={{
            ...managedBase,
            signInAccountLabel: 'Team',
            switchedToSignInAccount: true
          }}
        />
      </section>
    </div>
  )
}

export const namedAccount520 = defineFixture({
  width: 520,
  render: () => <NamedAccountNotices />
})

export const namedAccount360 = defineFixture({
  width: 360,
  render: () => <NamedAccountNotices />
})

const PINNED_UNAVAILABLE = [
  {
    title: 'Pinned account signed out',
    setup: {
      signIn: { signingIn: false, signIn: () => {} },
      signsInPinnedAccount: true,
      install: null,
      host: { kind: 'local' }
    }
  },
  {
    title: 'Pinned account removed',
    setup: { signIn: null, install: null, host: { kind: 'local' } }
  }
] satisfies { title: string; setup: NativeChatHostSetup }[]

/** The refusal of a chat pinned to an account with no sign-in of its own: composer, then transcript. */
export const pinnedAccountUnavailable = defineFixture({
  width: 640,
  render: () => (
    <div className={`${NATIVE_CHAT_APPEARANCE_ROOT_CLASS} space-y-5 p-3`}>
      {PINNED_UNAVAILABLE.map(({ title, setup }) => (
        <section key={title} className="space-y-2">
          <h3 className="text-2xs font-semibold tracking-wide text-muted-foreground uppercase">
            {title}
          </h3>
          <Composer agentLabel="Claude" reason="claudeBotAccountUnavailable" setup={setup} />
          <NativeChatHostSetupContext.Provider value={setup}>
            <NativeChatNoticeRow
              agentName="Claude"
              block={{
                type: 'text',
                tone: 'failure',
                ...agentSessionFailureWords(
                  agentSessionFailureFact('claudeBotAccountUnavailable'),
                  {
                    agentName: 'Claude',
                    surface: 'row'
                  }
                )
              }}
            />
          </NativeChatHostSetupContext.Provider>
        </section>
      ))}
    </div>
  )
})
