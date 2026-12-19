import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { AgentSessionMcpServer } from '../../../../../shared/agent-session/options/protocol/agent-session-mcp'
import type { AgentSessionMcpPanelState } from '../../../../../shared/agent-session/view/use-agent-session-mcp-panel'
import { NativeChatThreadGoalBanner } from '../session/goals/NativeChatThreadGoalBanner'
import { NativeChatMcpTrayView } from './NativeChatMcpTray'
import { i18n, loadRendererUiLanguage } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { nativeChatAppearanceStyle } from '../appearance/native-chat-appearance-style'

function server(
  name: string,
  status: AgentSessionMcpServer['status'],
  fields: Partial<AgentSessionMcpServer> = {}
): AgentSessionMcpServer {
  return {
    name,
    status,
    source: null,
    toolCount: null,
    error: null,
    canSignIn: false,
    canReconnect: false,
    canToggle: true,
    ...fields
  }
}

const CLAUDE_SERVERS: AgentSessionMcpServer[] = [
  server('e2e-probe', 'needs-auth', { source: 'project', canSignIn: true }),
  server('postgres', 'failed', {
    source: 'project',
    error: 'connection refused',
    canReconnect: true
  }),
  server('claude.ai Linear', 'connected', { source: 'claudeai', toolCount: 70 }),
  server('claude.ai Notion', 'connected', { source: 'claudeai', toolCount: 77 }),
  server('claude.ai Gmail', 'needs-auth', { source: 'claudeai', canSignIn: true }),
  server('claude.ai Mobbin', 'disabled', { source: 'claudeai' }),
  server('claude-artifacts', 'pending', { source: 'dynamic' })
]

const SIGN_IN_SERVERS: AgentSessionMcpServer[] = [
  server('e2e-probe', 'needs-auth', { source: 'project', canSignIn: true }),
  server('postgres', 'failed', {
    source: 'project',
    error: 'connection refused',
    canReconnect: true
  }),
  server('claude.ai Linear', 'connected', { source: 'claudeai', toolCount: 70 })
]

// Connected rows the agent can sign in to again: its http and claude.ai connectors, not a command.
const SIGN_IN_AGAIN_SERVERS: AgentSessionMcpServer[] = [
  server('figma', 'connected', {
    source: 'user',
    toolCount: 12,
    canSignIn: true,
    canSignInAgain: true
  }),
  server('postgres', 'connected', { source: 'user', toolCount: 8 }),
  server('claude.ai Linear', 'connected', {
    source: 'claudeai',
    toolCount: 70,
    canSignIn: true,
    canSignInAgain: true
  })
]

const GOAL = {
  objective: 'Ship the settings page with tests',
  status: 'active',
  tokenBudget: null,
  tokensUsed: 0,
  timeUsedSeconds: 754,
  createdAt: 0,
  updatedAt: 0
} as const

// The composer box is mocked, as the worker lifetime fixture does.
function fixture(
  state: Partial<AgentSessionMcpPanelState>,
  options: {
    runtime?: 'local' | 'remote'
    underGoal?: boolean
    manageable?: boolean
    agentLabel?: string
    width?: number
    shortViewport?: boolean
    language?: 'en' | 'de' | 'ru'
    focusFailure?: boolean
    expandFailure?: boolean
    fontSize?: number
    openMenu?: boolean
  } = {}
) {
  return defineFixture({
    width: options.width ?? 640,
    interact: async (frame) => {
      const language = options.language ?? 'en'
      await loadRendererUiLanguage(language)
      useAppStore.setState(({ settings }) =>
        settings ? { settings: { ...settings, uiLanguage: language } } : {}
      )
      await i18n.changeLanguage(language)
      if (options.focusFailure || options.expandFailure) {
        const button = frame.querySelector<HTMLButtonElement>('button[aria-expanded]')
        if (!button) {
          throw new Error('Failure status button missing')
        }
        if (options.expandFailure) {
          button.click()
        }
        if (options.focusFailure) {
          button.focus({ focusVisible: true })
        }
      }
      if (options.openMenu) {
        frame
          .querySelector('button[aria-haspopup="menu"]')
          ?.dispatchEvent(
            new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })
          )
      }
    },
    render: () => (
      <div
        style={nativeChatAppearanceStyle(
          options.fontSize ? { nativeChatAppearance: { fontSize: options.fontSize } } : {}
        )}
        className={
          options.shortViewport
            ? 'native-chat-appearance flex h-105 flex-col justify-end bg-background py-3'
            : 'native-chat-appearance bg-background py-3'
        }
      >
        {options.underGoal ? (
          <NativeChatThreadGoalBanner
            goal={GOAL}
            pending={false}
            hostChanges
            sendUnavailable={false}
            isVisible={false}
            runningTurn={null}
            onChange={() => {}}
          />
        ) : null}
        <NativeChatMcpTrayView
          state={{
            result: { status: 'ok' },
            servers: [],
            pending: null,
            signIn: null,
            failure: null,
            ...state
          }}
          agentLabel={options.agentLabel ?? 'Claude Code'}
          runtime={options.runtime ?? 'local'}
          run={() => {}}
          retry={() => {}}
          retrying={false}
          dismissSignIn={() => {}}
          openUrl={() => {}}
          onClose={() => {}}
          {...(options.manageable ? { manageServers: () => {} } : {})}
        />
        <div className="px-3 pt-2 sm:px-4">
          <div className="mx-auto h-20 w-full max-w-(--chat-content-max-width) rounded-xl border border-border bg-card px-3 py-2 text-sm text-muted-foreground">
            Ask anything, @ to mention files, / for commands
          </div>
        </div>
      </div>
    )
  })
}

export const groupedList = fixture({ servers: CLAUDE_SERVERS })

export const localSignIn = fixture({
  servers: SIGN_IN_SERVERS,
  signIn: { server: 'e2e-probe', url: 'https://example.com/oauth', finish: 'callback' }
})

export const remoteSignIn = fixture(
  {
    servers: SIGN_IN_SERVERS,
    signIn: { server: 'e2e-probe', url: 'https://example.com/oauth', finish: 'callback' }
  },
  { runtime: 'remote' }
)

export const claudeAiSignIn = fixture({
  servers: [
    server('claude.ai Gmail', 'needs-auth', { source: 'claudeai', canSignIn: true }),
    server('claude.ai Linear', 'connected', { source: 'claudeai', toolCount: 70 })
  ],
  signIn: { server: 'claude.ai Gmail', url: 'https://claude.ai/connectors', finish: 'external' },
  failure: { server: 'claude.ai Gmail', message: null }
})

export const signInAgain = fixture({ servers: SIGN_IN_AGAIN_SERVERS })

export const signInAgainMenu = fixture({ servers: SIGN_IN_AGAIN_SERVERS }, { openMenu: true })

export const signInAgainLocal = fixture({
  servers: SIGN_IN_AGAIN_SERVERS,
  signIn: { server: 'figma', url: 'https://example.com/oauth', finish: 'callback', again: true }
})

export const signInAgainRemote = fixture(
  {
    servers: SIGN_IN_AGAIN_SERVERS,
    signIn: { server: 'figma', url: 'https://example.com/oauth', finish: 'callback', again: true }
  },
  { runtime: 'remote' }
)

export const signInAgainClaudeAi = fixture({
  servers: SIGN_IN_AGAIN_SERVERS,
  signIn: {
    server: 'claude.ai Linear',
    url: 'https://claude.ai/connectors',
    finish: 'external',
    again: true
  }
})

export const rowFailure = fixture({
  servers: CLAUDE_SERVERS,
  failure: { server: 'postgres', message: 'Server is still starting' }
})

// A Codex chat before its first message: project servers come from config, not a thread.
export const codexBeforeStart = fixture({
  servers: [
    server('tracker', 'connected', { toolCount: 12 }),
    server('docs', 'not-started', { canToggle: false }),
    server('search', 'disabled', { canToggle: false })
  ]
})

export const notRunning = fixture({ result: { status: 'not-running' } })

export const readFailed = fixture({ result: { status: 'failed', message: null } })

export const failedShort360 = fixture(
  { result: { status: 'failed', message: 'Connection timed out.' } },
  { width: 360, manageable: true, language: 'en' }
)
export const failedLong360 = fixture(
  {
    result: {
      status: 'failed',
      message: 'Couldn’t read servers: connection to the host timed out after 30 seconds'
    }
  },
  { width: 360, manageable: true, language: 'en' }
)
export const failedVeryLong360Short = fixture(
  {
    result: {
      status: 'failed',
      message: `Couldn’t read servers: ${'The connection to the host timed out. '.repeat(8)}`.slice(
        0,
        300
      )
    }
  },
  { width: 360, shortViewport: true, manageable: true, language: 'en' }
)
export const failedFocused360 = fixture(
  { result: { status: 'failed', message: 'The connection to the host timed out. '.repeat(8) } },
  { width: 360, shortViewport: true, manageable: true, focusFailure: true }
)
export const failedExpanded360 = fixture(
  { result: { status: 'failed', message: 'The connection to the host timed out. '.repeat(8) } },
  { width: 360, shortViewport: true, manageable: true, expandFailure: true }
)
export const failedGerman360 = fixture(
  { result: { status: 'failed', message: null } },
  { width: 360, manageable: true, language: 'de' }
)
export const failedRussian360 = fixture(
  { result: { status: 'failed', message: null } },
  { width: 360, manageable: true, language: 'ru' }
)
export const failedLongGerman360 = fixture(
  {
    result: { status: 'failed', message: 'Die Verbindung zum Host ist fehlgeschlagen. '.repeat(8) }
  },
  { width: 360, shortViewport: true, manageable: true, language: 'de' }
)
export const failedLargeGerman360 = fixture(
  { result: { status: 'failed', message: 'Die Verbindung zum Host ist fehlgeschlagen.' } },
  { width: 360, shortViewport: true, manageable: true, language: 'de', fontSize: 20 }
)
export const failedLongRussian360 = fixture(
  { result: { status: 'failed', message: 'Не удалось подключиться к серверу. '.repeat(8) } },
  { width: 360, shortViewport: true, manageable: true, language: 'ru' }
)

export const underGoal = fixture({ servers: SIGN_IN_SERVERS }, { underGoal: true })

// A host with MCP servers on: Orca's group first, and the link to its settings.
export const orcaServers = fixture(
  {
    servers: [
      server('claude.ai Notion', 'connected', { source: 'claudeai', toolCount: 77 }),
      server('Linear', 'connected', { source: 'orca', toolCount: 23 }),
      server('Sentry', 'needs-auth', { source: 'orca', canSignIn: true }),
      server('Postgres', 'connected', { source: 'orca', toolCount: 8 }),
      server('Context7', 'connected', { source: 'orca', toolCount: 2 })
    ]
  },
  { manageable: true }
)

// Before the first message: the servers its next start gets, under the line saying so.
export const orcaServersAtRest = fixture(
  {
    result: { status: 'not-running' },
    servers: [
      server('Linear', 'not-started', { source: 'orca', canToggle: false }),
      server('Sentry', 'needs-auth', { source: 'orca', canToggle: false }),
      server('github', 'not-started', { source: 'project', canToggle: false }),
      server('playwright', 'disabled', { source: 'user', canToggle: false })
    ]
  },
  { manageable: true }
)

// A running agent that doesn't report how its servers are doing.
export const unreportedServers = fixture(
  {
    servers: [
      server('Linear', 'unreported', { source: 'orca', canToggle: false }),
      server('Context7', 'unreported', { source: 'orca', canToggle: false }),
      server('figma', 'unreported', { source: 'user', canToggle: false })
    ]
  },
  { manageable: true, agentLabel: 'Gemini CLI' }
)
