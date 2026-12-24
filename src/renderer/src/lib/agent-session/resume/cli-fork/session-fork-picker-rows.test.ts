import { describe, expect, it } from 'vitest'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import { buildAiVaultForkStartup } from '../../../../../../shared/ai-vault/resume/ai-vault-resume-startup'
import {
  collectSessionForkCandidates,
  sessionForkPickerGroups,
  typedForkSessionId,
  withForkStartFolder,
  type SessionForkPane
} from './session-fork-picker-rows'

const ID_A = 'aaaaaaaa-0000-4000-8000-000000000001'
const ID_B = 'bbbbbbbb-0000-4000-8000-000000000002'
const ID_C = 'cccccccc-0000-4000-8000-000000000003'
const ID_UNKNOWN = '7c1e09ab-52d4-4f0e-9b1a-3d6f8a2c4e10'

function historySession(overrides: Partial<AiVaultSession>): AiVaultSession {
  return {
    id: `local:${overrides.sessionId}`,
    executionHostId: 'local',
    agent: 'claude',
    sessionId: ID_A,
    title: 'Untitled',
    cwd: '/work/repo',
    branch: null,
    model: null,
    filePath: '/home/.claude/projects/repo/session.jsonl',
    codexHome: null,
    createdAt: null,
    updatedAt: null,
    modifiedAt: '2026-01-01T00:00:00.000Z',
    messageCount: 4,
    totalTokens: 0,
    previewMessages: [],
    queuedMessageCount: 0,
    subagentTranscriptCount: 0,
    resumeCommand: '',
    subagent: null,
    ...overrides
  }
}

function runningPane(
  sessionId: string,
  title: string,
  agent: SessionForkPane['session']['agent'] = 'claude'
): SessionForkPane {
  return { title, session: { agent, sessionId, cwd: null, codexHome: undefined } }
}

function pickerGroups(args: {
  sessions: AiVaultSession[]
  panes?: SessionForkPane[]
  query?: string
  typedIdAgents?: string[] | null
}) {
  const candidates = collectSessionForkCandidates(args.sessions, args.panes ?? [], {
    targetStatus: 'local',
    targetExecutionHostId: 'local',
    targetWslDistro: null,
    scopePaths: ['/work/repo']
  })
  return sessionForkPickerGroups(candidates, {
    query: args.query ?? '',
    executionHostId: 'local',
    typedIdAgents: args.typedIdAgents === undefined ? ['claude', 'codex'] : args.typedIdAgents
  })
}

function pickerRows(args: Parameters<typeof pickerGroups>[0]): string[] {
  return pickerGroups(args).flatMap(({ kind, rows }) =>
    rows.map(({ source }) => `${kind} ${source.session.agent} ${source.session.sessionId}`)
  )
}

describe('typedForkSessionId', () => {
  it('accepts only a whole UUID and keeps its letter case', () => {
    expect(typedForkSessionId(`  ${ID_UNKNOWN.toUpperCase()}\n`)).toBe(ID_UNKNOWN.toUpperCase())
    expect(typedForkSessionId('7c1e09ab')).toBeNull()
    expect(typedForkSessionId(`${ID_UNKNOWN} again`)).toBeNull()
    expect(typedForkSessionId(`${ID_UNKNOWN}0`)).toBeNull()
  })
})

describe('session fork picker groups', () => {
  it('files each session once: running here, then this workspace, then elsewhere', () => {
    expect(
      pickerRows({
        sessions: [
          historySession({ sessionId: ID_C, cwd: '/work/other' }),
          historySession({ sessionId: ID_B, cwd: '/work/repo/packages/app' }),
          historySession({ sessionId: ID_A })
        ],
        panes: [runningPane(ID_A, 'Has a record'), runningPane(ID_UNKNOWN, 'No record yet')]
      })
    ).toEqual([
      `running-here claude ${ID_UNKNOWN}`,
      `running-here claude ${ID_A}`,
      `this-workspace claude ${ID_B}`,
      `elsewhere claude ${ID_C}`
    ])
  })

  it('matches a running pane to its record by agent and exact id', () => {
    expect(
      pickerRows({
        sessions: [
          historySession({ sessionId: 'TaskA', agent: 'grok' }),
          historySession({
            sessionId: 'ses_1',
            agent: 'opencode2',
            structuredSession: { sessionId: 'chat', workspaceId: 'workspace' }
          })
        ],
        panes: [
          runningPane('taska', 'Another Grok session', 'grok'),
          runningPane('TaskA', 'Another agent'),
          runningPane('ses_1', 'OpenCode 2 reports itself as opencode', 'opencode')
        ]
      })
    ).toEqual([
      'running-here grok taska',
      'running-here claude TaskA',
      'running-here opencode2 ses_1',
      'this-workspace grok TaskA'
    ])
  })

  it('leaves out sessions that cannot be forked into this workspace', () => {
    expect(
      pickerRows({
        sessions: [
          historySession({ sessionId: ID_A, executionHostId: 'ssh:devbox' }),
          historySession({ sessionId: ID_B, messageCount: 0 }),
          historySession({ sessionId: ID_C, agent: 'gemini' })
        ]
      })
    ).toEqual([])
  })

  it('offers an id that no session has to each agent that can fork by id', () => {
    const sessions = [historySession({ sessionId: ID_A })]
    expect(
      pickerRows({
        sessions,
        query: ID_UNKNOWN,
        typedIdAgents: ['claude', 'codex', 'gemini', 'pi']
      })
    ).toEqual([`not-in-history claude ${ID_UNKNOWN}`, `not-in-history codex ${ID_UNKNOWN}`])
    expect(pickerRows({ sessions, query: ID_UNKNOWN, typedIdAgents: null })).toEqual([])
    expect(pickerRows({ sessions, query: ID_UNKNOWN.slice(0, 8) })).toEqual([])
  })

  it('forks a pasted id as its own session and leaves the Codex account alone', () => {
    const [group] = pickerGroups({ sessions: [], query: ID_UNKNOWN, typedIdAgents: ['codex'] })
    const startup = buildAiVaultForkStartup({
      session: group.rows[0].source.session,
      host: {
        platform: 'darwin',
        agentHostPlatform: 'darwin',
        codexHome: null,
        liveShell: undefined
      },
      settings: { agentDefaultArgs: { codex: '' } }
    })
    expect(startup?.command).toBe(
      `codex '-c' 'disable_paste_burst=true' '-c' 'check_for_update_on_startup=false' '-c' 'tui.resume_cwd=current' 'fork' '${ID_UNKNOWN}'`
    )
    expect(startup).not.toHaveProperty('providerSession')
    expect(startup).not.toHaveProperty('envToDelete')
  })

  it('never offers a listed id by id, even when that session cannot be forked here', () => {
    const elsewhere = historySession({ sessionId: ID_UNKNOWN, executionHostId: 'ssh:devbox' })
    expect(pickerRows({ sessions: [elsewhere], query: ID_UNKNOWN })).toEqual([])
    expect(
      pickerRows({
        sessions: [historySession({ sessionId: ID_UNKNOWN })],
        query: ID_UNKNOWN.toUpperCase()
      })
    ).toEqual([`this-workspace claude ${ID_UNKNOWN}`])
  })
})

describe('withForkStartFolder', () => {
  const startFolder = (session: Partial<AiVaultSession>, workspacePath: string) =>
    withForkStartFolder({ kind: 'history-row', session: historySession(session) }, workspacePath)
      .session.cwd

  it('keeps a folder inside the workspace and drops one outside it', () => {
    expect(startFolder({ cwd: '/work/repo/packages/app' }, '/work/repo')).toBe(
      '/work/repo/packages/app'
    )
    expect(startFolder({ cwd: '/work/repo-two' }, '/work/repo')).toBeNull()
  })

  it('recognizes a WSL folder by its Windows alias', () => {
    const workspacePath = '\\\\wsl.localhost\\Ubuntu\\home\\me\\repo'
    const session = { cwd: '/home/me/repo/app', filePath: 'C:\\sessions\\rollout.jsonl' }
    expect(startFolder({ ...session, cwdAliases: [`${workspacePath}\\app`] }, workspacePath)).toBe(
      '/home/me/repo/app'
    )
    expect(startFolder(session, workspacePath)).toBeNull()
  })
})
