// @vitest-environment happy-dom
import { createElement } from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import { publishBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { useAppStore } from '@/store'
import type { AiVaultAgent, AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { AI_VAULT_VIEW_OPTIONS_STORAGE_KEY } from '../scope/ai-vault-view-options-persistence'
import AiVaultPanel from './AiVaultPanel'

const initial = useAppStore.getState()

function row(id: string, agent: AiVaultAgent, memberSessionId?: string): AiVaultSession {
  return {
    id,
    executionHostId: 'local',
    agent,
    sessionId: id,
    title: id,
    cwd: '/repo',
    branch: null,
    model: null,
    filePath: `/history/${id}.jsonl`,
    codexHome: null,
    createdAt: null,
    updatedAt: null,
    modifiedAt: '2026-11-04T10:00:00.000Z',
    messageCount: 4,
    totalTokens: 10,
    previewMessages: [],
    queuedMessageCount: 0,
    subagentTranscriptCount: 0,
    resumeCommand: '',
    subagent: null,
    ...(memberSessionId
      ? { structuredSession: { sessionId: memberSessionId, workspaceId: 'fw' } }
      : {})
  }
}

const HISTORY = [
  row('room-claude', 'claude', 'bot-group-member-a'),
  row('room-codex-1', 'codex', 'bot-group-member-b'),
  row('room-codex-2', 'codex', 'bot-group-member-c'),
  row('solo-codex', 'codex'),
  row('solo-claude', 'claude')
]

function silentHost(): unknown {
  return new Proxy(() => new Promise(() => {}), {
    get: (_target, key) =>
      key === 'then' ? undefined : String(key).startsWith('on') ? () => () => {} : silentHost()
  })
}

beforeEach(() => {
  vi.stubGlobal(
    'api',
    new Proxy(
      {},
      {
        get: (_target, key) =>
          key === 'aiVault'
            ? {
                listSessions: async () => ({
                  sessions: HISTORY,
                  issues: [],
                  scannedAt: '2026-11-04T12:00:00.000Z'
                }),
                cancelListSessions: async () => {}
              }
            : silentHost()
      }
    )
  )
  useAppStore.setState({ settings: getDefaultSettings('/home/ada') })
  publishBotGroups([
    {
      id: 'group-1',
      name: 'triage team',
      hostId: 'local',
      revision: 1,
      folder: 'group-triage',
      folderWorkspaceId: 'fw',
      createdAt: 1,
      replyMode: { kind: 'mentions' },
      members: [
        { botId: 'a', sessionId: 'bot-group-member-a' },
        { botId: 'b', sessionId: 'bot-group-member-b' },
        { botId: 'c', sessionId: 'bot-group-member-c' }
      ]
    }
  ])
})

afterEach(() => {
  cleanup()
  publishBotGroups([])
  localStorage.clear()
  useAppStore.setState(initial, true)
  vi.unstubAllGlobals()
})

const renderPanel = () =>
  render(
    createElement(
      TooltipProvider,
      null,
      createElement(ConfirmationDialogProvider, null, createElement(AiVaultPanel))
    )
  )
const countLabel = async () =>
  (await screen.findByRole('button', { name: /^All sessions, [1-9]/ })).getAttribute('aria-label')

it('does not report a group room as hidden sessions when nothing is filtered', async () => {
  renderPanel()
  expect(await countLabel()).toBe('All sessions, 3 sessions')
})

it('counts a group room once on both sides when an agent filter hides sessions', async () => {
  localStorage.setItem(
    AI_VAULT_VIEW_OPTIONS_STORAGE_KEY,
    JSON.stringify({ disabledAgents: ['claude'] })
  )
  renderPanel()
  expect(await countLabel()).toBe('All sessions, 2 of 3 sessions')
})
