// @vitest-environment happy-dom
import { act, cleanup, render, renderHook } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import {
  agentSessionFailureFact,
  type AgentSessionFailureFact
} from '../../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../../shared/agent-session/failures/agent-session-failure-words'
import { AGENT_SESSION_FAILURE_COPY } from '../../../../../../shared/agent-session/failures/agent-session-failure-copy'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { i18n } from '@/i18n/i18n'
import { NativeChatTranscriptRow } from '../../messages/rows/NativeChatTranscriptRow'
import { useNativeChatTranscriptRowContext } from './use-native-chat-transcript-row-context'
import { useNativeChatTranscriptSlots } from './use-native-chat-transcript-slots'
import englishCatalog from '../../../../i18n/locales/en.json'
import runtimeEnglishCatalog from '../../../../i18n/en-runtime-required.json'

// Shipped host English that journal rows already hold; readers must keep matching it exactly.
const SHIPPED_RESTORED_WITH_HISTORY =
  "Antigravity couldn't reopen its earlier session, so this chat continues in a new conversation that includes its earlier messages."
const MCP_REPLACEMENT = AGENT_SESSION_FAILURE_COPY.sessionReplacedForMcpServers

// A sentinel catalog renames Antigravity, as a translation may, while its host still writes English.
beforeAll(async () => {
  i18n.addResourceBundle(
    'zh',
    'translation',
    {
      auto: { lib: { agent: { catalog: { '691dd11789': 'Antigravity-ZH' } } } },
      components: {
        'native-chat': {
          failureWords: {
            sessionRestoredWithHistory: 'RESTORED-ZH {{agent}}',
            sessionReplacedForMcpServers: 'MCP-REPLACED-ZH'
          }
        }
      }
    },
    true,
    true
  )
  await act(async () => {
    await i18n.changeLanguage('zh')
  })
})

afterAll(async () => {
  i18n.removeResourceBundle('zh', 'translation')
  await i18n.changeLanguage('en')
})

afterEach(cleanup)

/** The host's words for this fact, naming the agent as the host does. */
function hostText(hostName: string): string {
  return agentSessionFailureWords(agentSessionFailureFact('sessionRestoredWithHistory'), {
    surface: 'row',
    agentName: hostName
  }).text
}

/** What an Antigravity chat's transcript row shows for one restored-session status line. */
function shownRow(
  text: string,
  failure: AgentSessionFailureFact = agentSessionFailureFact('sessionRestoredWithHistory')
): string {
  const message: NativeChatMessage = {
    id: 'restored',
    role: 'system',
    source: 'transcript',
    timestamp: 1,
    blocks: [
      {
        type: 'text',
        text,
        tone: 'warning',
        failure
      }
    ]
  }
  const { result: slots } = renderHook(() =>
    useNativeChatTranscriptSlots({
      messages: [message],
      turnKeys: [undefined],
      liveTurnKey: undefined,
      receipts: new Map(),
      turnStatuses: { active: null, completedByTurn: {} },
      turnDiffs: new Map(),
      expandedTurnKeys: new Set(),
      isWorking: false,
      lifecycleWorking: false,
      line: { tailRow: null, thinking: false }
    })
  )
  const { result: context } = renderHook(() =>
    useNativeChatTranscriptRowContext({
      session: { agent: 'antigravity', sessionId: 'session-1' },
      turnBot: null,
      hostWork: undefined,
      expandSignal: false,
      revealedDiff: null,
      taskListPredecessors: new Map(),
      expandedTurnIds: new Set(),
      onToggleExpandedTurn: () => {},
      onScrollMessageToTop: () => {},
      readerAtEnd: () => true,
      onRevealDiff: () => {}
    })
  )
  expect(context.current.agentName).toBe('Antigravity-ZH')
  const slot = slots.current.slots.find((entry) => entry.kind === 'message')
  if (!slot) {
    throw new Error('no message slot')
  }
  const { container } = render(<NativeChatTranscriptRow slot={slot} context={context.current} />)
  return container.textContent ?? ''
}

describe('restored-with-history notice under a translated agent label', () => {
  it('recognizes the host English name and shows the translated label', () => {
    const shown = shownRow(hostText('Antigravity'))
    expect(shown).toContain('RESTORED-ZH Antigravity-ZH')
    expect(shown).not.toContain("couldn't reopen")
  })

  it('translates a legacy row holding the shipped English, whichever reason wrote it', () => {
    expect(hostText('Antigravity')).toBe(SHIPPED_RESTORED_WITH_HISTORY)
    expect(shownRow(SHIPPED_RESTORED_WITH_HISTORY)).toContain('RESTORED-ZH Antigravity-ZH')
  })

  it('keeps host words with extra prose or another agent verbatim', () => {
    const extra = `${hostText('Antigravity')} Session abc123 expired.`
    expect(shownRow(extra)).toContain(extra)
    const otherAgent = hostText('Codex')
    expect(shownRow(otherAgent)).toContain(otherAgent)
  })
})

describe('MCP replacement notice', () => {
  const fact = agentSessionFailureFact('sessionReplacedForMcpServers')

  it('translates the host words for a deliberate MCP replacement', () => {
    const host = agentSessionFailureWords(fact, { surface: 'row', agentName: 'Antigravity' }).text
    expect(host).toBe(MCP_REPLACEMENT)
    expect(shownRow(host, fact)).toContain('MCP-REPLACED-ZH')
  })

  it('keeps altered host words verbatim', () => {
    const extra = `${MCP_REPLACEMENT} (session abc123)`
    expect(shownRow(extra, fact)).toContain(extra)
  })

  it('ships English defaults for both loss sentences in the desktop catalogs', () => {
    for (const catalog of [englishCatalog, runtimeEnglishCatalog]) {
      const words = catalog.components['native-chat'].failureWords
      expect(words.sessionReplacedForMcpServers).toBe(MCP_REPLACEMENT)
      expect(words.sessionRestoredWithHistory).toBe(
        "{{agent}} couldn't reopen its earlier session, so this chat continues in a new conversation that includes its earlier messages."
      )
    }
  })
})
