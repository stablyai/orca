import { useCallback, useMemo, useRef, useState } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import {
  NATIVE_CHAT_TRANSCRIPT_COLUMN_CLASS,
  nativeChatAppearanceStyle,
  nativeChatTranscriptOuterClass
} from '../appearance/native-chat-appearance-style'
import { NativeChatDock, NativeChatDockTranscript } from '../pane/dock/NativeChatDock'
import {
  NativeChatDockJoinedCardHost,
  type NativeChatSignInDockView
} from '../pane/dock/NativeChatDockJoinedCardHost'
import { useNativeChatDockJoinedCard } from '../pane/dock/native-chat-dock-joined-card'
import { NativeChatQueuedMessageList } from '../queue/NativeChatQueuedMessageList'
import type { StructuredAgentSessionQueuedMessagesController } from '../queue/use-structured-agent-session-queued-messages'
import { useUsageLimitDockFocusRecovery } from '../usage/native-chat-usage-limit-dock-focus'
import {
  NativeChatOrcaStopContext,
  useNativeChatOrcaStopView
} from '../messages/notices/native-chat-orca-stop-context'
import {
  UsageLimitFixtureProviders,
  usageLimitFixtureMessages,
  type UsageLimitFixtureState
} from '../usage/native-chat-usage-limit-fixture-state'
import { NativeChatHostSetupContext, type NativeChatHostSetup } from './native-chat-host-setup'
import { NativeChatTranscriptSignInNotice } from './NativeChatSignInRow'
import { useNativeChatSignInVisibilityStore } from './use-native-chat-sign-in-visibility'

const USAGE_STATE: UsageLimitFixtureState = {
  agent: 'Codex',
  window: 'session',
  resetIn: 120,
  auto: 'off',
  handOff: 'ready',
  frame: true
}

const RAW_SECRET_DIAGNOSTIC = [
  'Authorization: Bearer sk-ant-api03-SECRETTOKEN1234567890abcdef',
  'Cookie: session_id=super-secret-cookie-value',
  'Error reading /Users/alice/.codex/auth.json?token=tok_secret_999&ok=1'
].join('\n')

function returnedQueueController(): StructuredAgentSessionQueuedMessagesController {
  return {
    cards: [
      {
        messageId: 'q-returned-1',
        position: 0,
        state: 'returned',
        hold: 'returned',
        text: 'Explain the auth handshake.',
        returnedReason: "Codex isn't signed in.",
        returnedRejection: { kind: 'notSignedIn' }
      }
    ],
    queueCapable: true,
    holds: () => false,
    agentMail: [],
    agentMailEditable: () => false,
    mailLeads: false,
    stopping: false,
    clearCapable: true,
    pause: null,
    resume: async () => true,
    clear: async () => true,
    queuePending: null,
    pending: () => null,
    steer: async () => {},
    remove: async () => {},
    editCapable: false,
    editor: undefined,
    edit: async () => {},
    steerHead: undefined,
    isWorking: false
  }
}

function ControlledUsageStopProvider({
  active,
  children
}: {
  active: boolean
  children: React.ReactNode
}) {
  const base = useNativeChatOrcaStopView()
  const value = useMemo(
    () =>
      active
        ? base
        : {
            ...base,
            usageLimitTurnItemId: null,
            usageLimitCut: null
          },
    [active, base]
  )
  return (
    <NativeChatOrcaStopContext.Provider value={value}>
      {children}
    </NativeChatOrcaStopContext.Provider>
  )
}

function JoinedComposerBox({
  composerRef
}: {
  composerRef: React.RefObject<HTMLTextAreaElement | null>
}) {
  const joinedCard = useNativeChatDockJoinedCard('composer')
  return (
    <div data-native-chat-composer-scope="harness" className="shrink-0 px-3 pt-2 pb-4 sm:px-4">
      <div className="mx-auto max-w-(--chat-content-max-width)">
        {joinedCard}
        <div
          className={`border border-chat-composer-border bg-chat-composer-surface p-1.5 shadow-xs ${
            joinedCard ? 'rounded-b-xl' : 'rounded-xl'
          }`}
        >
          <textarea
            ref={composerRef}
            data-fixture-composer=""
            data-native-chat-prompt-editor="true"
            aria-label="Message"
            className="block min-h-12 w-full resize-none bg-transparent px-2 py-2 text-sm text-chat-foreground outline-none"
            defaultValue="Keep this draft intact"
          />
        </div>
      </div>
    </div>
  )
}

function SignInRealCssHarness() {
  const rootRef = useRef<HTMLDivElement>(null)
  const composerRef = useRef<HTMLTextAreaElement>(null)
  const questionAnswerRef = useRef<HTMLTextAreaElement>(null)
  const focusComposer = useCallback(() => {
    composerRef.current?.focus()
  }, [])
  const focusController = useUsageLimitDockFocusRecovery({
    rootRef,
    isVisible: true,
    scopeKey: 'harness',
    composerShown: true,
    answerablePrompt: false,
    questionAnswerInputRef: questionAnswerRef,
    focusComposer
  })
  const { store: visibilityStore, snapshot: visibility } = useNativeChatSignInVisibilityStore(
    rootRef,
    true
  )

  const [paneWidth, setPaneWidth] = useState(410)
  const [paneHeight, setPaneHeight] = useState(520)
  const [signInActive, setSignInActive] = useState(true)
  const [signInState, setSignInState] = useState<'signedOut' | 'unconfirmed'>('signedOut')
  const [usageActive, setUsageActive] = useState(false)
  const [piMode, setPiMode] = useState(false)
  const [diagEnabled, setDiagEnabled] = useState(true)
  const [announcement, setAnnouncement] = useState<{ id: number; text: string } | null>(null)
  const [signInClicks, setSignInClicks] = useState(0)
  const [sendClicks, setSendClicks] = useState(0)

  const queueController = useMemo(() => returnedQueueController(), [])
  const agentName = piMode ? 'Pi' : 'Codex'

  const hostSetup = useMemo<NativeChatHostSetup>(
    () => ({
      signIn: signInActive
        ? {
            signingIn: false,
            unconfirmed: signInState === 'unconfirmed',
            loginCommand: piMode ? 'pi' : 'codex login',
            signIn: () => {
              setSignInClicks((count) => count + 1)
              setSignInState('unconfirmed')
            }
          }
        : null,
      install: null,
      host: { kind: 'local' },
      signInVisibility: visibilityStore,
      signInOwner: visibility.owner,
      signInOwnerKey: visibility.ownerKey,
      onInlineSignInFocus: (surfaceKey, target) =>
        focusController.markInlineSurfaceFocused(surfaceKey, target)
    }),
    [
      signInActive,
      signInState,
      piMode,
      visibilityStore,
      visibility.owner,
      visibility.ownerKey,
      focusController
    ]
  )

  const signInDock = useMemo<NativeChatSignInDockView | null>(() => {
    if (!signInActive) {
      return null
    }
    return {
      owner: visibility.owner,
      announcement,
      card:
        visibility.owner === 'dock'
          ? {
              agentName,
              state: signInState,
              signInButton: {
                label: 'Sign in',
                busy: false,
                description: piMode
                  ? 'Opens a terminal and runs `pi`.'
                  : 'Opens a terminal and runs `codex login`.',
                onClick: () => {
                  setSignInClicks((count) => count + 1)
                  setSignInState('unconfirmed')
                }
              },
              slashCommandStep: piMode ? 'Then type /login in the terminal' : undefined,
              sendTarget: {
                kind: 'steerHeldCard',
                messageId: 'q-returned-1',
                disabled: false,
                disabledReason: null
              },
              onSendTarget: () => setSendClicks((count) => count + 1),
              diagnostic: diagEnabled ? RAW_SECRET_DIAGNOSTIC : undefined
            }
          : null
    }
  }, [signInActive, visibility.owner, announcement, agentName, signInState, piMode, diagEnabled])

  return (
    <div
      data-sign-in-harness=""
      data-visibility-owner={visibility.owner}
      data-sign-in-clicks={signInClicks}
      data-send-clicks={sendClicks}
      className="flex flex-col gap-2"
    >
      <div className="flex flex-wrap gap-1 text-xs">
        <button
          type="button"
          data-harness-toggle-signin=""
          onClick={() => setSignInActive((value) => !value)}
        >
          toggle-signin
        </button>
        <button
          type="button"
          data-harness-toggle-usage=""
          onClick={() => setUsageActive((value) => !value)}
        >
          toggle-usage
        </button>
        <button
          type="button"
          data-harness-set-unconfirmed=""
          onClick={() => setSignInState('unconfirmed')}
        >
          set-unconfirmed
        </button>
        <button
          type="button"
          data-harness-emit-refusal=""
          onClick={() =>
            setAnnouncement((prev) => ({
              id: (prev?.id ?? 0) + 1,
              text: `${agentName} isn't signed in.`
            }))
          }
        >
          emit-refusal
        </button>
        <button type="button" data-harness-width-410="" onClick={() => setPaneWidth(410)}>
          w410
        </button>
        <button type="button" data-harness-width-394="" onClick={() => setPaneWidth(396)}>
          w396
        </button>
        <button type="button" data-harness-width-395="" onClick={() => setPaneWidth(397)}>
          w397
        </button>
        <button type="button" data-harness-toggle-diag="" onClick={() => setDiagEnabled((v) => !v)}>
          toggle-diag
        </button>
        <button type="button" data-harness-height-380="" onClick={() => setPaneHeight(380)}>
          h380
        </button>
        <button type="button" data-harness-height-520="" onClick={() => setPaneHeight(520)}>
          h520
        </button>
        <button type="button" data-harness-toggle-pi="" onClick={() => setPiMode((v) => !v)}>
          toggle-pi
        </button>
      </div>

      <NativeChatHostSetupContext.Provider value={hostSetup}>
        <UsageLimitFixtureProviders state={USAGE_STATE} active>
          {(block) => (
            <ControlledUsageStopProvider active={usageActive}>
              <div
                ref={rootRef}
                data-native-chat-root=""
                className="native-chat-appearance flex flex-col overflow-hidden border border-border bg-chat-canvas"
                style={{ ...nativeChatAppearanceStyle({}), width: paneWidth, height: paneHeight }}
              >
                <NativeChatDockJoinedCardHost
                  messages={usageActive ? usageLimitFixtureMessages(block) : []}
                  agentName={agentName}
                  joinTo="composer"
                  rootRef={rootRef}
                  focusController={focusController}
                  signInDock={signInDock}
                >
                  <NativeChatDockTranscript>
                    <div
                      data-fixture-transcript=""
                      data-native-chat-scroll=""
                      className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto [overflow-anchor:none]"
                    >
                      <div className={nativeChatTranscriptOuterClass(false)}>
                        <div
                          data-native-chat-transcript-column=""
                          className={`${NATIVE_CHAT_TRANSCRIPT_COLUMN_CLASS} text-sm text-chat-foreground`}
                        >
                          {Array.from({ length: 24 }, (_, index) => (
                            <p key={index} className="py-1">
                              Transcript row {index + 1}: waiting for {agentName} authentication.
                            </p>
                          ))}
                          {signInActive ? (
                            <div data-fixture-inline-signin-row="" className="py-1">
                              <NativeChatTranscriptSignInNotice
                                agentName={agentName}
                                account="system"
                                rowId="fixture-inline-row"
                                fallback={() => <span>{agentName} isn&apos;t signed in.</span>}
                              />
                            </div>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  </NativeChatDockTranscript>
                  <NativeChatDock>
                    <NativeChatQueuedMessageList
                      controller={queueController}
                      chatWorktreeId={null}
                    />
                    <JoinedComposerBox composerRef={composerRef} />
                  </NativeChatDock>
                </NativeChatDockJoinedCardHost>
              </div>
            </ControlledUsageStopProvider>
          )}
        </UsageLimitFixtureProviders>
      </NativeChatHostSetupContext.Provider>
    </div>
  )
}

export const interactionHarness = defineFixture({
  render: () => <SignInRealCssHarness />
})
