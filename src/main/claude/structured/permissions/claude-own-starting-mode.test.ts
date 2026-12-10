import type { PermissionMode } from '@anthropic-ai/claude-agent-sdk'
import { describe, expect, it } from 'vitest'
import {
  claudeOwesOwnStart,
  claudeOwnOpeningMode,
  claudeOwnSettingsStartInAuto,
  setClaudeOwnAwarePermissionMode,
  type ClaudeOwnSettingsFacts
} from './claude-own-starting-mode'
import { claimClaudePermissionModeRequest } from './claude-permission-mode-ladder'
import { claudeBuildPermissionMode } from './claude-plan-approval-mode'

const own = (facts: ClaudeOwnSettingsFacts = {}): ClaudeOwnSettingsFacts => ({
  launchIntent: {},
  firstRootInit: { permissionMode: 'default' },
  ...facts
})
const settings = (effective: Record<string, unknown>): unknown => ({ effective })
const build = (facts: ClaudeOwnSettingsFacts): PermissionMode =>
  claudeBuildPermissionMode({ appliedInputOptions: new Map(), ...own(facts) })

describe("a chat on Claude's own settings", () => {
  it('takes the terminal auto start only where nothing else chose its mode', () => {
    expect(claudeOwnSettingsStartInAuto(own(), settings({}))).toBe(true)

    const named = [
      settings({ permissions: { defaultMode: 'default' } }),
      settings({ defaultMode: 'default' }),
      settings({ permissions: { disableAutoMode: 'disable' } }),
      settings({ disableAutoMode: 'disable' }),
      // An unread settings answer proves nothing.
      null
    ]
    for (const each of named) {
      expect(claudeOwnSettingsStartInAuto(own(), each)).toBe(false)
    }
    const chosen = [
      own({ launchIntent: { permissionMode: 'default' } }),
      own({ permissionPick: 1 }),
      own({ firstRootInit: { permissionMode: 'plan' } }),
      { firstRootInit: { permissionMode: 'default' } }
    ]
    for (const each of chosen) {
      expect(claudeOwnSettingsStartInAuto(each, settings({}))).toBe(false)
    }
  })

  it("builds in auto until Claude refuses it or the chat's mode is chosen", () => {
    expect(build({ ownStartsInAuto: true })).toBe('auto')
    expect(build({ ownStartsInAuto: false })).toBe('default')
    expect(build({ ownStartsInAuto: true, autoDisabled: true })).toBe('default')
    expect(
      build({
        ownStartsInAuto: true,
        autoUnsettled: { kind: 'time', retryAt: Number.MAX_SAFE_INTEGER }
      })
    ).toBe('default')
    expect(build({ ownStartsInAuto: true, autoUnsettled: { kind: 'time', retryAt: 0 } })).toBe(
      'auto'
    )
    expect(build({ ownStartsInAuto: true, permissionPick: 1 })).toBe('default')
  })

  it('names the mode its first message will run in before Claude reports one', () => {
    // A Manual opening stays unnamed until the settings say whether it becomes the auto start.
    expect(claudeOwnOpeningMode(own())).toBeUndefined()
    expect(claudeOwnOpeningMode(own({ ownStartsInAuto: true }))).toBe('auto')
    expect(claudeOwnOpeningMode(own({ ownStartsInAuto: false }))).toBe('ask')
    expect(claudeOwnOpeningMode(own({ ownStartsInAuto: true, autoDisabled: true }))).toBe('ask')
    const opened = (permissionMode: string | null): string | undefined =>
      claudeOwnOpeningMode(own({ firstRootInit: { permissionMode } }))
    expect(opened('acceptEdits')).toBe('accept-edits')
    expect(opened('auto')).toBe('auto')
    expect(opened('plan')).toBe('plan')
    expect(opened('bypassPermissions')).toBe('full-access')
    // An older CLI names no opening mode, and Orca has no name for some.
    expect(opened(null)).toBeUndefined()
    expect(opened('dontAsk')).toBeUndefined()
    // A mode Orca launched with or one picked in the chat is not Claude's own.
    const chosen = [
      own({ launchIntent: { permissionMode: 'default' }, ownStartsInAuto: false }),
      own({ permissionPick: 1, ownStartsInAuto: false })
    ]
    for (const each of chosen) {
      expect(claudeOwnOpeningMode(each)).toBeUndefined()
    }
  })

  it('owes that start to any input, as an opening message names no mode', () => {
    const chat = (facts: ClaudeOwnSettingsFacts, applied: [string, string][] = []) => ({
      ...own({ ownStartsInAuto: true, ...facts }),
      appliedInputOptions: new Map(applied),
      reportedOptions: {}
    })
    expect(claudeOwesOwnStart(chat({}))).toBe(true)
    expect(claudeOwesOwnStart(chat({}, [['buildPermissionMode', 'auto']]))).toBe(false)
    expect(claudeOwesOwnStart(chat({}, [['interactionMode', 'plan']]))).toBe(false)
    expect(claudeOwesOwnStart(chat({ ownStartsInAuto: false }))).toBe(false)
    expect(claudeOwesOwnStart(chat({ permissionPick: 1 }))).toBe(false)
  })

  it('runs Manual where Claude refuses its auto, and still fails a chosen auto', async () => {
    const refusingAuto = (written: PermissionMode[]) => ({
      setPermissionMode: (mode: PermissionMode): Promise<void> => {
        written.push(mode)
        return mode === 'auto'
          ? Promise.reject(
              new Error('Cannot set permission mode to auto: auto mode unavailable for this model')
            )
          : Promise.resolve()
      }
    })

    const ownWrites: PermissionMode[] = []
    const ownSession = { ...own({ ownStartsInAuto: true }), connection: refusingAuto(ownWrites) }
    await expect(setClaudeOwnAwarePermissionMode(ownSession, 'auto')).resolves.toBeNull()
    expect(ownWrites).toEqual(['auto', 'default'])
    // The refusal is remembered, so the next message does not ask for auto again at once.
    expect(claudeBuildPermissionMode({ appliedInputOptions: new Map(), ...ownSession })).toBe(
      'default'
    )

    const chosenWrites: PermissionMode[] = []
    const chosen = {
      launchIntent: { permissionMode: 'auto' },
      connection: refusingAuto(chosenWrites)
    }
    await expect(setClaudeOwnAwarePermissionMode(chosen, 'auto')).rejects.toThrow(
      'Cannot set permission mode to auto'
    )
    expect(chosenWrites).toEqual(['auto'])
  })

  it('writes no Manual behind a newer request when its auto is refused', async () => {
    const writes: PermissionMode[] = []
    let refuse = (): void => {}
    const session = {
      ...own({ ownStartsInAuto: true }),
      connection: {
        setPermissionMode: (mode: PermissionMode): Promise<void> => {
          writes.push(mode)
          return mode === 'auto'
            ? new Promise((_resolve, reject) => {
                refuse = () => reject(new Error('Cannot set permission mode to auto: unavailable'))
              })
            : Promise.resolve()
        }
      }
    }
    const asked = setClaudeOwnAwarePermissionMode(session, 'auto')
    // A pick or a switch to Plan made while auto is unanswered: its answer decides the mode.
    claimClaudePermissionModeRequest(session)
    refuse()
    await expect(asked).resolves.toBeNull()
    expect(writes).toEqual(['auto'])
  })

  it('keeps no Manual written while its auto is only refused for now', async () => {
    const connection = { setPermissionMode: (): Promise<void> => Promise.resolve() }
    const refusedForNow: ClaudeOwnSettingsFacts = {
      ownStartsInAuto: true,
      autoUnsettled: { kind: 'time', retryAt: Number.MAX_SAFE_INTEGER }
    }
    // Leaving Plan during the wait writes Manual, which must not outlast the wait.
    await expect(
      setClaudeOwnAwarePermissionMode({ ...own(refusedForNow), connection }, 'default')
    ).resolves.toBeNull()
    // Manual is the mode to keep where the chat picked it or Claude's settings turn auto off.
    const kept = [
      own({ ...refusedForNow, launchIntent: { permissionMode: 'default' }, permissionPick: 1 }),
      own({ ownStartsInAuto: true, autoDisabled: true }),
      own({ ownStartsInAuto: false })
    ]
    for (const each of kept) {
      await expect(
        setClaudeOwnAwarePermissionMode({ ...each, connection }, 'default')
      ).resolves.toBe('default')
    }
    await expect(
      setClaudeOwnAwarePermissionMode({ ...own({ ownStartsInAuto: true }), connection }, 'auto')
    ).resolves.toBe('auto')
  })
})
