// Opening a chat that waits on an approval, step by step, through the real read owner and card: the
// host behind `window.api.runtime` is an in-memory script, so nothing runs and every request is inert.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { nativeChatAppearanceStyle } from '../appearance/native-chat-appearance-style'
import { NativeChatStructuredPromptCard } from './NativeChatStructuredPromptCard'
import { useStructuredPromptResponseHold } from './use-structured-prompt-response-hold'
import { respondToStructuredAgentSessionPrompt } from './structured-agent-session-prompt-response'
import { useStructuredAgentSessionRead } from '../session/structured/read/use-structured-agent-session-read'
import { useStructuredAgentSessionMutate } from '../session/structured/writes/use-structured-agent-session-mutate'
import { pendingStructuredSessionPrompts } from '../../../../../shared/agent-session/view/structured-agent-session-message-projection'
import {
  host,
  installHost,
  LOCAL,
  type ScriptedChat
} from '../../../component-fixtures/structured-session-scripted-host'

/** One chat pane's prompt slot, read the way the chat reads it. */
function ScriptedChatPrompt({ sessionId }: { sessionId: string }): React.JSX.Element {
  const read = useStructuredAgentSessionRead({ sessionId, target: LOCAL, isVisible: true })
  const stateRef = useRef(read.state)
  stateRef.current = read.state
  const mutation = useStructuredAgentSessionMutate({ sessionId, target: LOCAL, stateRef })
  const prompts = pendingStructuredSessionPrompts({
    journalItems: read.state.items,
    currentRequests: read.state.currentRequests,
    actionablePromptIds: read.state.actionablePromptIds
  })
  const promptResponse = useStructuredPromptResponseHold((item, response) =>
    respondToStructuredAgentSessionPrompt({ item, response, action: mutation.admit() })
  )
  const answerInputRef = useRef<HTMLTextAreaElement>(null)
  const cards = prompts.map((prompt) => prompt.itemId).join(',') || 'none'
  const authority = read.state.requestAuthority?.version ?? 'history only'
  const status = read.state.status
  useEffect(() => {
    host.record({ session: sessionId, step: status, cards, authority })
  }, [authority, cards, sessionId, status])
  const prompt = prompts[0] ?? null
  return (
    <div data-fixture-chat={sessionId} className="flex flex-col gap-2">
      <div className="font-mono text-2xs text-muted-foreground">
        {sessionId} · status {read.state.status} · live {String(read.readCurrent)} · cards{' '}
        <span data-fixture-cards>{cards}</span> · authority{' '}
        <span data-fixture-authority>{authority}</span>
      </div>
      <div className="min-h-[96px]">
        {prompt ? (
          <NativeChatStructuredPromptCard
            key={`${prompt.itemId}:${prompt.revision}`}
            prompt={prompt}
            promptResponse={promptResponse}
            onCancel={() => {}}
            shouldFocus={false}
            answerInputRef={answerInputRef}
          />
        ) : (
          <div className="text-xs text-muted-foreground" data-fixture-no-card>
            No pending card
          </div>
        )}
      </div>
    </div>
  )
}

function StepLog(): React.JSX.Element {
  const log = useSyncExternalStore(host.subscribeLog, host.getLog)
  return (
    <ol className="font-mono text-2xs text-muted-foreground" data-fixture-log>
      {log.map((entry, index) => (
        <li key={index}>
          +{entry.at}ms {entry.session} {entry.step} cards={entry.cards} authority=
          {entry.authority}
        </li>
      ))}
    </ol>
  )
}

const BASE: Omit<ScriptedChat, 'sessionId'> = {
  historyPrompt: 'approval-a',
  live: true,
  firstRead: 'answer',
  reply: 'accept'
}

const MATRIX: { label: string; chat: Omit<ScriptedChat, 'sessionId'> }[] = [
  { label: 'still live', chat: { ...BASE, actionable: ['approval-a'] } },
  { label: 'resolved since history', chat: { ...BASE, live: false, actionable: ['approval-a'] } },
  { label: 'no request', chat: { ...BASE, historyPrompt: null } },
  { label: 'superseded (not actionable)', chat: { ...BASE, live: false, actionable: [] } },
  { label: 'no actionable list (older host)', chat: { ...BASE, live: false } },
  { label: 'first read late', chat: { ...BASE, actionable: ['approval-a'], firstRead: 'late' } },
  {
    label: 'first read fails once',
    chat: { ...BASE, actionable: ['approval-a'], firstRead: 'fail' }
  },
  {
    label: 'first read never answers',
    chat: { ...BASE, actionable: ['approval-a'], firstRead: 'never' }
  },
  { label: 'reply refused (stale)', chat: { ...BASE, actionable: ['approval-a'], reply: 'stale' } },
  {
    label: 'reply slow (double press)',
    chat: { ...BASE, actionable: ['approval-a'], reply: 'slow' }
  }
]

/** Every case side by side; each "Open" mounts a fresh chat whose steps the buttons drive. */
function Matrix({ narrow = false }: { narrow?: boolean }): React.JSX.Element {
  const [opened, setOpened] = useState<Record<string, number>>({})
  const [shownB, setShownB] = useState<'a' | 'b'>('a')
  const open = (sessionId: string, chat: Omit<ScriptedChat, 'sessionId'>) => {
    host.script({ ...chat, sessionId })
    setOpened((current) => ({ ...current, [sessionId]: (current[sessionId] ?? 0) + 1 }))
  }
  return (
    <div
      className="native-chat-appearance flex flex-col gap-4 bg-chat-canvas p-4"
      style={nativeChatAppearanceStyle({})}
    >
      {MATRIX.map(({ label, chat }, index) => {
        const sessionId = `case-${index + 1}`
        return (
          <section key={sessionId} className="flex flex-col gap-2 border-b border-border pb-3">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <strong>{label}</strong>
              <button
                type="button"
                data-fixture-open={sessionId}
                onClick={() => open(sessionId, chat)}
              >
                Open
              </button>
              <button
                type="button"
                data-fixture-marker={sessionId}
                onClick={() => host.marker(sessionId)}
              >
                Opening marker
              </button>
              <button
                type="button"
                data-fixture-release={sessionId}
                onClick={() => host.release(sessionId)}
              >
                Late read lands
              </button>
              <button
                type="button"
                data-fixture-resolve={sessionId}
                onClick={() => host.resolveElsewhere(sessionId)}
              >
                Resolved elsewhere
              </button>
            </div>
            {opened[sessionId] ? (
              <div style={narrow ? { maxWidth: 320 } : undefined}>
                <ScriptedChatPrompt
                  key={`${sessionId}#${opened[sessionId]}`}
                  sessionId={sessionId}
                />
              </div>
            ) : null}
          </section>
        )
      })}
      <section className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <strong>switch A ⇄ B</strong>
          <button
            type="button"
            data-fixture-open="switch"
            onClick={() => {
              host.script({
                ...BASE,
                sessionId: 'switch-a',
                actionable: ['approval-a'],
                firstRead: 'late'
              })
              host.script({
                ...BASE,
                sessionId: 'switch-b',
                historyPrompt: 'approval-b',
                actionable: ['approval-b'],
                firstRead: 'late'
              })
              setShownB('a')
              setOpened((current) => ({ ...current, switch: (current.switch ?? 0) + 1 }))
            }}
          >
            Open A
          </button>
          <button type="button" data-fixture-show="b" onClick={() => setShownB('b')}>
            Show B
          </button>
          <button type="button" data-fixture-show="a" onClick={() => setShownB('a')}>
            Show A
          </button>
          <button
            type="button"
            data-fixture-marker="switch"
            onClick={() => host.marker(shownB === 'a' ? 'switch-a' : 'switch-b')}
          >
            Opening marker
          </button>
          <button
            type="button"
            data-fixture-release="switch"
            onClick={() => {
              host.release('switch-a')
              host.release('switch-b')
            }}
          >
            Late reads land
          </button>
        </div>
        {opened.switch ? (
          <ScriptedChatPrompt
            key={`${shownB}#${opened.switch}`}
            sessionId={shownB === 'a' ? 'switch-a' : 'switch-b'}
          />
        ) : null}
      </section>
      <StepLog />
    </div>
  )
}

/** Opens case 1 (still live) and stops after the opening marker, before the first answer: the
 *  frame that, before the fix, drew no card. */
async function openToMarker(frame: HTMLElement, sessionId: string): Promise<void> {
  frame.querySelector<HTMLButtonElement>(`[data-fixture-open="${sessionId}"]`)?.click()
  await new Promise((resolve) => setTimeout(resolve, 50))
  frame.querySelector<HTMLButtonElement>(`[data-fixture-marker="${sessionId}"]`)?.click()
  await new Promise((resolve) => setTimeout(resolve, 50))
}

export const matrix = defineFixture({
  width: 720,
  setup: installHost,
  render: () => <Matrix />
})

export const narrow = defineFixture({
  width: 360,
  setup: installHost,
  render: () => <Matrix narrow />
})

/** Case 6 (first read late), captured after the opening marker and before the late read lands. */
export const markerBeforeAnswer = defineFixture({
  width: 720,
  setup: installHost,
  render: () => <Matrix />,
  interact: (frame) => openToMarker(frame, 'case-6')
})
