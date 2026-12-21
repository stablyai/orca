import React from 'react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { CommentMarkdownLinkClickHandler } from '@/components/comment-markdown/comment-markdown-element-renderers'
import type { CodeBlockRunState } from '../../../../../../shared/code-block-terminal-run'
import type { TerminalPreviewDataPayload } from '../../../../../../shared/terminal/replay/terminal-preview'
import { NativeChatLinkClickContext } from '../../links/actions/native-chat-link-click-context'
import { NativeChatCodeBlockRunOutput } from './NativeChatCodeBlockRunOutput'

const lines = [
  'Starting device sign-in…',
  'To authenticate please go to: https://login.example.com/device?code=482913',
  'Waiting for the browser…'
]
const input = { send: async () => {}, interrupt: async () => {} }

/** A run still going: its output is read again every half second, as the real poll does. */
function Running(): React.JSX.Element {
  const [polls, setPolls] = React.useState(0)
  const [clicked, setClicked] = React.useState<string | null>(null)
  React.useEffect(() => {
    const timer = setInterval(() => setPolls((count) => count + 1), 500)
    return () => clearInterval(timer)
  }, [])
  const state: CodeBlockRunState = {
    status: 'running',
    output: `${lines.join('\n')}${'.'.repeat(polls % 4)}`,
    input
  }
  const onLinkClick = React.useCallback<CommentMarkdownLinkClickHandler>((event, href) => {
    event.preventDefault()
    setClicked(href ?? null)
  }, [])
  return (
    <NativeChatLinkClickContext.Provider value={onLinkClick}>
      <div className="native-chat-appearance bg-background p-4">
        <div className="overflow-hidden rounded-lg border border-chat-code-border bg-chat-code-surface">
          <div className="flex h-7.5 items-center px-3 font-sans text-xs text-chat-foreground-faint">
            Bash
          </div>
          <pre className="m-0 px-3.5 pt-0.5 pb-3 font-mono text-chat-code text-chat-code-foreground">
            echo sign-in
          </pre>
          <NativeChatCodeBlockRunOutput
            state={state}
            hidden={false}
            onToggleHidden={() => {}}
            ptyId={null}
          />
        </div>
        <p className="mt-2 font-mono text-xs text-chat-foreground-faint">
          {clicked ? `link handler got ${clicked}` : 'no link clicked'}
        </p>
      </div>
    </NativeChatLinkClickContext.Provider>
  )
}

export const runningWithLink = defineFixture({ width: 560, render: () => <Running /> })

/** A click on the link while the run is re-read reaches the chat's link handler with the whole URL. */
export const runningLinkClicked = defineFixture({
  width: 560,
  render: () => <Running />,
  interact: async (frame) => {
    await new Promise((resolve) => setTimeout(resolve, 1200))
    frame.querySelector<HTMLAnchorElement>('pre a')?.click()
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
})

const CHOICES = ['Acme Cloud', 'Self-hosted', 'Skip for now']
const FAKE_PTY = 'fixture-pty'

/** The fake CLI's screen with `selected` highlighted, as an arrow-key menu redraws it. */
function menuScreen(selected: number): string {
  const rows = [
    '$ acme-cli login && ./deploy.sh',
    'acme-cli 4.2.0, signed in to build-box-1',
    '\x1b[32m?\x1b[0m Select your hosting option: \x1b[2m(Use arrow keys)\x1b[0m',
    ...CHOICES.map((choice, index) =>
      index === selected ? `\x1b[36m❯ ${choice}\x1b[0m` : `  ${choice}`
    )
  ]
  return `\x1b[H\x1b[2J${rows.join('\r\n')}`
}

/** A fake PTY behind the preview bridge: arrows move the menu, so typed keys visibly reach it. */
function installFakeMenuPty(): void {
  let selected = 0
  const listeners = new Set<(payload: TerminalPreviewDataPayload) => void>()
  const emit = (data: string): void => {
    for (const listener of listeners) {
      listener({ type: 'data', ptyId: FAKE_PTY, data, bytes: data.length })
    }
  }
  window.api.terminalPreview = {
    connect: async () => ({
      snapshot: { data: menuScreen(selected), cols: 64, rows: 8 },
      replay: []
    }),
    input: async (_ptyId, data) => {
      const step =
        data === '\x1b[B' || data === '\x1bOB' ? 1 : data === '\x1b[A' || data === '\x1bOA' ? -1 : 0
      selected = Math.min(CHOICES.length - 1, Math.max(0, selected + step))
      emit(menuScreen(selected))
      return true
    },
    fit: async (_ptyId, cols, rows) => ({ cols, rows }),
    ack: async () => {},
    unsubscribe: async () => {},
    onData: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  }
}

function Block({
  state,
  ptyId
}: {
  state: CodeBlockRunState
  ptyId: string | null
}): React.JSX.Element {
  return (
    <div className="native-chat-appearance bg-background p-4">
      <div className="overflow-hidden rounded-lg border border-chat-code-border bg-chat-code-surface">
        <div className="flex h-7.5 items-center px-3 font-sans text-xs text-chat-foreground-faint">
          Bash
        </div>
        <pre className="m-0 px-3.5 pt-0.5 pb-3 font-mono text-chat-code text-chat-code-foreground">
          acme-cli login && ./deploy.sh
        </pre>
        <NativeChatCodeBlockRunOutput
          state={state}
          hidden={false}
          onToggleHidden={() => {}}
          ptyId={ptyId}
        />
      </div>
    </div>
  )
}

const waitingState: CodeBlockRunState = {
  status: 'running',
  output: 'acme-cli 4.2.0, signed in to build-box-1',
  input,
  waiting: true,
  terminal: { handle: 'term_fixture', ptyId: FAKE_PTY }
}

/** Quiet at an arrow-key menu: the block says it waits and shows the run's own terminal. */
export const waitingForInput = defineFixture({
  width: 560,
  setup: installFakeMenuPty,
  render: () => <Block state={waitingState} ptyId={FAKE_PTY} />,
  interact: async () => {
    await new Promise((resolve) => setTimeout(resolve, 600))
  }
})

/** Interact focuses the terminal; Down arrows typed into it move the menu in the PTY. */
export const typingIntoTerminal = defineFixture({
  width: 560,
  setup: installFakeMenuPty,
  render: () => <Block state={waitingState} ptyId={FAKE_PTY} />,
  interact: async (frame) => {
    await new Promise((resolve) => setTimeout(resolve, 600))
    const interact = [...frame.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Interact')
    )
    interact?.click()
    await new Promise((resolve) => setTimeout(resolve, 100))
    const keys = document.activeElement
    if (!(keys instanceof HTMLTextAreaElement)) {
      throw new Error('Interact should hand the keyboard to the terminal')
    }
    // Stands in for the chat's shortcuts: none of the terminal's keys may reach them.
    let chatSawKey = false
    const chatShortcuts = (): void => {
      chatSawKey = true
    }
    document.addEventListener('keydown', chatShortcuts)
    for (const [key, keyCode] of [
      ['Tab', 9],
      ['Escape', 27],
      ['ArrowDown', 40]
    ] as const) {
      keys.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, keyCode, bubbles: true }))
    }
    document.removeEventListener('keydown', chatShortcuts)
    if (chatSawKey || document.activeElement !== keys) {
      throw new Error('Keys typed into the terminal must stay there')
    }
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
})

/** Answered in its terminal: the final output and status land back in the block. */
export const exitedAfterInteract = defineFixture({
  width: 560,
  render: () => (
    <Block
      ptyId={null}
      state={{
        status: 'done',
        output: [
          'acme-cli 4.2.0, signed in to build-box-1',
          '✔ Select your hosting option: Self-hosted',
          'Deployed to build-box-1'
        ].join('\n'),
        exitCode: 0
      }}
    />
  )
})

/** The block finished as a reply went out: the host refused it, and the line and refusal stay under the exit. */
function EndsWhileReplying(): React.JSX.Element {
  const [done, setDone] = React.useState(false)
  const lateInput = React.useMemo(
    () => ({
      send: async () => {
        setDone(true)
        throw new Error('code_block_run_input_refused')
      },
      interrupt: async () => {}
    }),
    []
  )
  const output = 'Continue? [y/N]'
  return (
    <Block
      ptyId={null}
      state={
        done
          ? { status: 'done', output, exitCode: 0 }
          : { status: 'running', output, input: lateInput, waiting: true }
      }
    />
  )
}

export const replyRefusedAfterExit = defineFixture({
  width: 560,
  render: () => <EndsWhileReplying />,
  interact: async (frame) => {
    const field = frame.querySelector<HTMLInputElement>('input[type="text"]')
    if (!field) {
      throw new Error('A run waiting with no terminal shows the reply line')
    }
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, 'y')
    field.dispatchEvent(new Event('input', { bubbles: true }))
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 200))
    const kept = frame.querySelector<HTMLInputElement>('input[type="text"]')
    if (kept?.value !== 'y' || !frame.textContent?.includes('did not take the reply')) {
      throw new Error('The unsent reply and its refusal must outlive the run')
    }
  }
})
