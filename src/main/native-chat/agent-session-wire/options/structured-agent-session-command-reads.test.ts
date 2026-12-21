import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionSlashCommand } from '../../../../shared/agent-session/agent-session-wire'
import { MCP_SKILL_NOTICES } from '../../../../shared/native-chat/input/composer/native-chat-reported-skill'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import { createStructuredAgentSessionCommandReads } from './structured-agent-session-command-reads'

function readsFor(input: {
  readCommands: () => AgentSessionSlashCommand[] | undefined
  refreshCommands?: () => Promise<void>
}) {
  return createStructuredAgentSessionCommandReads(
    () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: command reads touch only adapter.readCommands, adapter.refreshCommands, adapter.atRestCommands and store.getRecord.
      ({
        adapter: {
          readCommands: input.readCommands,
          ...(input.refreshCommands ? { refreshCommands: input.refreshCommands } : {})
        },
        store: { getRecord: () => undefined }
      }) as unknown as Pick<StructuredAgentSessionHostDeps, 'adapter' | 'store'>
  )
}

afterEach(() => {
  vi.useRealTimers()
})

describe('createStructuredAgentSessionCommandReads', () => {
  it('awaits live MCP skill refresh on commandsOnRequest reads and returns newly discovered skills', async () => {
    let commands: AgentSessionSlashCommand[] = [{ name: 'clear', kind: 'command' }]
    const reads = readsFor({
      readCommands: () => commands,
      refreshCommands: async () => {
        await Promise.resolve()
        commands = [
          ...commands,
          { name: 'team-skills:code-review', kind: 'skill', description: 'Review PRs', mcp: true }
        ]
      }
    })

    const result = await reads.settled('session-1', true)
    expect(result).toEqual({
      commands: [
        { name: 'clear', kind: 'command' },
        { name: 'team-skills:code-review', kind: 'skill', description: 'Review PRs', mcp: true }
      ],
      commandsPending: false
    })
  })

  it('reports commandsPending: true when live refresh outlasts the refresh budget', async () => {
    vi.useFakeTimers()
    let finishRefresh!: () => void
    let commands: AgentSessionSlashCommand[] = [{ name: 'clear', kind: 'command' }]
    const reads = readsFor({
      readCommands: () => commands,
      refreshCommands: () =>
        new Promise<void>((resolve) => {
          finishRefresh = () => {
            commands = [
              ...commands,
              { name: 'team-skills:review', kind: 'skill', description: 'Review', mcp: true }
            ]
            resolve()
          }
        })
    })

    const pendingRead = reads.settled('session-1', true)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(await pendingRead).toEqual({
      commands: [{ name: 'clear', kind: 'command' }],
      commandsPending: true
    })

    finishRefresh()
    await Promise.resolve()
  })

  it('keeps commandsPending: true while an HTTP MCP server is still connecting and clears once ready', async () => {
    let connected = false
    let commands: AgentSessionSlashCommand[] = [{ name: 'clear', kind: 'command' }]
    const reads = readsFor({
      readCommands: () => commands,
      refreshCommands: async () => {
        commands = connected
          ? [
              { name: 'clear', kind: 'command' },
              { name: 'team-skills:review', kind: 'skill', description: 'Review', mcp: true }
            ]
          : [
              { name: 'clear', kind: 'command' },
              {
                name: 'team-skills:',
                kind: 'skill',
                description: MCP_SKILL_NOTICES.connecting,
                unavailableReason: MCP_SKILL_NOTICES.connecting,
                mcp: true
              }
            ]
      }
    })

    expect(await reads.settled('session-1', true)).toEqual({
      commands: [
        { name: 'clear', kind: 'command' },
        {
          name: 'team-skills:',
          kind: 'skill',
          description: MCP_SKILL_NOTICES.connecting,
          unavailableReason: MCP_SKILL_NOTICES.connecting,
          mcp: true
        }
      ],
      commandsPending: true
    })

    connected = true
    expect(await reads.settled('session-1', true)).toEqual({
      commands: [
        { name: 'clear', kind: 'command' },
        { name: 'team-skills:review', kind: 'skill', description: 'Review', mcp: true }
      ],
      commandsPending: false
    })
  })

  it('routes an overlapping at-rest to live transition through refreshCommands and keeps commandsPending: true', async () => {
    vi.useFakeTimers()
    let liveCommands: AgentSessionSlashCommand[] | undefined
    let finishRefresh!: () => void
    const refreshCommands = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishRefresh = resolve
        })
    )
    const reads = createStructuredAgentSessionCommandReads(
      () =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: command reads touch only adapter.readCommands, adapter.refreshCommands, adapter.atRestCommands and store.getRecord.
        ({
          adapter: {
            readCommands: () => liveCommands,
            refreshCommands,
            atRestCommands: {
              read: () => undefined,
              settled: async () => {
                liveCommands = [
                  { name: 'clear', kind: 'command' },
                  {
                    name: 'team-skills:',
                    kind: 'skill',
                    description: MCP_SKILL_NOTICES.connecting,
                    unavailableReason: MCP_SKILL_NOTICES.connecting,
                    mcp: true
                  }
                ]
                return [{ name: 'clear', kind: 'command' }]
              },
              snapshot: () => ({
                commands: [{ name: 'clear', kind: 'command' }],
                commandsPending: false
              }),
              onChange: () => () => {}
            }
          },
          store: { getRecord: () => ({ sessionId: 'session-1' }) }
        }) as unknown as Pick<StructuredAgentSessionHostDeps, 'adapter' | 'store'>
    )

    const resultPromise = reads.settled('session-1', true)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(refreshCommands).toHaveBeenCalledWith('session-1')
    expect(await resultPromise).toEqual({
      commands: [
        { name: 'clear', kind: 'command' },
        {
          name: 'team-skills:',
          kind: 'skill',
          description: MCP_SKILL_NOTICES.connecting,
          unavailableReason: MCP_SKILL_NOTICES.connecting,
          mcp: true
        }
      ],
      commandsPending: true
    })
    finishRefresh()
    await Promise.resolve()
  })
})
