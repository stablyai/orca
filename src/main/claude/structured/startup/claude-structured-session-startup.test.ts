import { describe, expect, it } from 'vitest'
import { ClaudeSlashCommandCatalog } from '../../command-catalog/claude-slash-command-catalog'
import type { ClaudeSession } from '../claude-structured-session-state'
import { createClaudeInitProof } from './claude-structured-init-proof'
import { claudeStructuredSessionOptionsFrom } from '../launch/claude-structured-session-options'
import { openClaudeSession } from './claude-structured-session-startup'

describe('openClaudeSession', () => {
  it('fails the start when a refusal landed before the open installed onRefusal', async () => {
    const initProof = createClaudeInitProof()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: openClaudeSession reads only these fields before it returns.
    const session = {
      connection: {},
      options: new Map(),
      reportedOptions: {},
      confirmedOptions: new Set(),
      capabilities: [],
      commands: new ClaudeSlashCommandCatalog(),
      optionMutationSequence: 0,
      reportedModelMutation: 0
    } as unknown as ClaudeSession
    const late: Error[] = []
    initProof.refuse()
    const opened = openClaudeSession({
      session,
      facts: Promise.resolve({
        init: null,
        initProof,
        initialization: {},
        resumesTranscript: false,
        requestTimeoutMs: undefined
      }),
      readSettings: () => new Promise(() => {}),
      isCurrent: () => true,
      diagnose: () => {},
      onLateRefusal: (error) => late.push(error),
      report: () => {}
    })
    await expect(opened).rejects.toThrow('claude provider session expected')
    expect(late.map((error) => error.message)).toEqual(['claude provider session expected'])
  })

  it("reports an own-settings chat's mode once its settings are read, before any message", async () => {
    const reported = async (settings: unknown, later?: string | null): Promise<unknown[]> => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the open and its settings read use only these fields.
      const session = {
        connection: {},
        launchIntent: {},
        options: new Map(),
        appliedInputOptions: new Map(),
        reportedOptions: {},
        confirmedOptions: new Set(),
        capabilities: [],
        commands: new ClaudeSlashCommandCatalog(),
        optionMutationSequence: 0,
        reportedModelMutation: 0
      } as unknown as ClaudeSession
      const modes: unknown[] = []
      const opened = await openClaudeSession({
        session,
        facts: Promise.resolve({
          init: null,
          initProof: createClaudeInitProof(),
          initialization: { current_permission_mode: 'default' },
          resumesTranscript: false,
          requestTimeoutMs: undefined
        }),
        readSettings: () => Promise.resolve(settings),
        isCurrent: () => true,
        diagnose: () => {},
        onLateRefusal: () => {},
        report: (event) => {
          if (event.type === 'options-reported') {
            modes.push(event.reportedOptions.reportedPermissionMode)
          }
        }
      })
      await session.startupSettings
      if (later !== undefined) {
        session.reportedOptions.reportedPermissionMode = later
        modes.push(claudeStructuredSessionOptionsFrom(session, null).current.reportedPermissionMode)
      }
      return [opened.reportedOptions.reportedPermissionMode, ...modes]
    }
    // Unnamed while the settings are unread, then the terminal's auto start.
    expect(await reported({ effective: {} })).toEqual([undefined, 'auto'])
    expect(await reported({ effective: { permissions: { defaultMode: 'default' } } })).toEqual([
      undefined,
      'ask'
    ])
    // Claude's own report wins from then on, a mode Orca has no name for (null) included.
    expect(await reported({ effective: {} }, 'ask')).toEqual([undefined, 'auto', 'ask'])
    expect(await reported({ effective: {} }, null)).toEqual([undefined, 'auto', null])
  })
})
