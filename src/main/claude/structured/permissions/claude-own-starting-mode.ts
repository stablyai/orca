// With no starting mode named in its settings, Claude's terminal starts in auto and its chat
// process in Manual; a chat on Claude's own settings takes the terminal's start.

import type { PermissionMode } from '@anthropic-ai/claude-agent-sdk'
import type { ClaudeSession } from '../claude-structured-session-state'
import {
  claudeAutoRetryDue,
  claudeInPlan,
  readClaudeSettingsAutoDisabled
} from './claude-full-access-refusal'
import {
  ClaudePermissionModeUnsettled,
  setClaudeAllowedPermissionMode
} from './claude-permission-mode-ladder'
import { claudePermissionModeName } from '../startup/claude-structured-init-proof'

export type ClaudeOwnSettingsFacts = Partial<
  Pick<
    ClaudeSession,
    | 'launchIntent'
    | 'permissionPick'
    | 'firstRootInit'
    | 'ownStartsInAuto'
    | 'autoDisabled'
    | 'autoUnsettled'
    | 'appliedInputOptions'
  >
>

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function record(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null
}

/** Launched with no mode of Orca's and none picked since: Claude's own settings decide. */
export function claudeRunsOwnSettings(session: ClaudeOwnSettingsFacts): boolean {
  return (
    session.launchIntent !== undefined &&
    session.launchIntent.permissionMode === undefined &&
    session.permissionPick === undefined
  )
}

/** Whether Claude's merged settings name a starting mode, at the top level or under
 *  `permissions` as Claude reads it; undefined when the settings could not be read. */
export function readClaudeSettingsNamesStartingMode(settings: unknown): boolean | undefined {
  const effective = record(record(settings)?.effective)
  return effective
    ? typeof (record(effective.permissions)?.defaultMode ?? effective.defaultMode) === 'string'
    : undefined
}

/** An own-settings chat that opened in Manual only because no setting names a mode. */
export function claudeOwnSettingsStartInAuto(
  session: ClaudeOwnSettingsFacts,
  settings: unknown
): boolean {
  return (
    claudeRunsOwnSettings(session) &&
    session.firstRootInit?.permissionMode === 'default' &&
    readClaudeSettingsNamesStartingMode(settings) === false &&
    readClaudeSettingsAutoDisabled(settings) === false
  )
}

/** The terminal's starting mode for such a chat, while Claude may still accept it. */
export function claudeOwnStartingMode(session: ClaudeOwnSettingsFacts): PermissionMode | undefined {
  if (
    session.ownStartsInAuto !== true ||
    !claudeRunsOwnSettings(session) ||
    session.autoDisabled === true
  ) {
    return undefined
  }
  return session.autoUnsettled !== undefined && !claudeAutoRetryDue(session) ? undefined : 'auto'
}

/** The mode an own-settings chat will run its first message in, to show until Claude reports
 *  one: Claude sends no mode report before the first message. Unknown while a Manual opening
 *  may still become the terminal's start. */
export function claudeOwnOpeningMode(session: ClaudeOwnSettingsFacts): string | undefined {
  const opened = session.firstRootInit?.permissionMode
  if (!claudeRunsOwnSettings(session) || opened == null) {
    return undefined
  }
  if (opened === 'default') {
    if (session.ownStartsInAuto === undefined) {
      return undefined
    }
    if (claudeOwnStartingMode(session) === 'auto') {
      return 'auto'
    }
  }
  return claudePermissionModeName(opened) ?? undefined
}

/** A chat outside Plan whose terminal start Claude has not been given: an opening message
 *  carries no mode of its own, so any input settles it. */
export function claudeOwesOwnStart(
  session: ClaudeOwnSettingsFacts & Parameters<typeof claudeInPlan>[0]
): boolean {
  return (
    claudeOwnStartingMode(session) === 'auto' &&
    !claudeInPlan(session) &&
    session.appliedInputOptions.get('buildPermissionMode') !== 'auto'
  )
}

/** Writes `mode` and resolves to the build mode to record. Where an own-settings chat's auto is
 *  refused it runs Manual, as Claude's own start does. That Manual, like any mode written while
 *  auto is only refused for now, is not the chat's mode to keep: null, so auto stays owed. */
export async function setClaudeOwnAwarePermissionMode(
  session: Parameters<typeof setClaudeAllowedPermissionMode>[0] & ClaudeOwnSettingsFacts,
  mode: PermissionMode,
  options?: { timeoutMs?: number }
): Promise<PermissionMode | null> {
  const own = mode === 'auto' && claudeRunsOwnSettings(session)
  // The write claims its request before it first waits.
  const asked = setClaudeAllowedPermissionMode(session, mode, options)
  const request = session.permissionModeRequests
  let written: PermissionMode
  try {
    written = await asked
  } catch (error) {
    if (!own || error instanceof ClaudePermissionModeUnsettled) {
      throw error
    }
    // A newer request (a pick, Plan, another send) went out behind this one: its answer decides
    // the mode, and Manual written now would land after it.
    if (session.permissionModeRequests === request) {
      await setClaudeAllowedPermissionMode(session, 'default', options)
    }
    return null
  }
  const owesAuto =
    session.ownStartsInAuto === true &&
    session.autoDisabled !== true &&
    claudeRunsOwnSettings(session)
  return owesAuto && written !== 'auto' ? null : written
}
