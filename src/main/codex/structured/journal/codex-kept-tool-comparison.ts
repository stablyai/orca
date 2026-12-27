import { isDeepStrictEqual } from 'node:util'
import type { AgentJournalToolCallItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { readRecord } from '../../app-server/codex-item-field-readers'
import * as payload from '../../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import * as cut from '../../../native-chat/agent-session-journal/output/journal-tool-output-cap'

const commands = ['shell', 'read', 'search', 'list']
export function isCommand(call: AgentJournalToolCallItem): boolean {
  return commands.includes(call.name) && typeof readRecord(call.input).command === 'string'
}

// Old rows omit the turn ID. A sparse snapshot can also omit command classification and output.
export function matchesOldCall(
  saved: AgentJournalToolCallItem,
  incoming: AgentJournalToolCallItem
) {
  const prior = readRecord(saved.input)
  const next = readRecord(incoming.input)
  const same = saved.name === incoming.name
  const shell = incoming.name === 'shell' || (saved.name === 'shell' && isCommand(incoming))
  if (isCommand(saved) && 'command' in next && (same || shell)) {
    const { command, cwd } = next
    const sameDirectory = cwd == null || prior.cwd == null || cwd === prior.cwd
    return (command == null || command === prior.command) && sameDirectory
  }
  return same && (incoming.input == null || isDeepStrictEqual(saved.input, incoming.input))
}

export type KeptCallComparison = {
  /** The turn the saved call belongs to, when known. */
  owner: string | null | undefined
  compatible: boolean
  sameCall: boolean
  /** The same call, state, name and input. */
  sameTool: boolean
  /** `sameTool` with the same output. */
  sameResult: boolean
  /** The capture names no app or another one, so the saved app no longer applies. */
  revokesApp: boolean
  reloadsApp: boolean
}

export function compareKeptCall(
  saved: AgentJournalToolCallItem,
  incoming: AgentJournalToolCallItem,
  owner: string | null | undefined,
  { capture, hasArguments }: { capture?: boolean | string; hasArguments?: boolean }
): KeptCallComparison {
  const changesApp = typeof capture === 'string' && saved.mcpApp?.resourceUri !== capture
  const revokesApp = changesApp && Boolean(saved.mcpApp)
  const omitsSavedInput = hasArguments && incoming.input == null && saved.input != null
  const compatible = !omitsSavedInput && !revokesApp && outcomesAgree(saved, incoming)
  const sameCall = owner
    ? owner === incoming.codexHelperTurnId
    : compatible && matchesOldCall(saved, incoming)
  const sameTool =
    sameCall &&
    saved.state === incoming.state &&
    saved.name === incoming.name &&
    isDeepStrictEqual(saved.input, incoming.input)
  const sameResult = sameTool && saved.output?.digest === incoming.output?.digest
  return {
    owner,
    compatible,
    sameCall,
    sameTool,
    sameResult,
    revokesApp,
    reloadsApp: revokesApp || (Boolean(owner) && changesApp && !sameResult)
  }
}

function outcomesAgree(
  saved: AgentJournalToolCallItem,
  incoming: AgentJournalToolCallItem
): boolean {
  const sparse = incoming.exitCode == null && incoming.state === 'completed'
  const statesAgree =
    saved.state === incoming.state || (isCommand(saved) && (saved.exitCode == null || sparse))
  return (
    statesAgree &&
    (saved.exitCode == null || incoming.exitCode == null || saved.exitCode === incoming.exitCode)
  )
}

export type KeptResultComparison = {
  /** Both rows show the same command. */
  sameCommand: boolean
  /** A saved cut preview, from a history that predates the preview flag. */
  legacyPreview: AgentJournalToolCallItem | undefined
  preview: boolean
  /** The saved row was written before the call's own final record. */
  provisional: boolean
  /** The incoming record settles a status the saved row left open. */
  finalizes: boolean
  addsDuration: boolean
  /** The incoming record names what the saved row shows as a plain shell command. */
  classifies: boolean
  /** The incoming output is missing or shorter than the saved one. */
  shorter: boolean
  /** The incoming record may add to the saved row. */
  accepted: boolean
}

export function compareKeptResult(
  saved: AgentJournalToolCallItem,
  incoming: AgentJournalToolCallItem,
  { owner, sameTool }: KeptCallComparison,
  readLegacyPreview: () => AgentJournalToolCallItem | undefined
): KeptResultComparison {
  const sameCommand = isCommand(saved) && (!owner || matchesOldCall(saved, incoming))
  const addsDuration = saved.durationMs == null && incoming.durationMs != null
  const reportsStatus =
    saved.exitCode == null &&
    (incoming.exitCode != null ||
      (incoming.state === 'failed' && (saved.state !== 'failed' || addsDuration)))
  const legacyPreview =
    sameCommand && (reportsStatus || incoming.output) ? readLegacyPreview() : undefined
  const preview = Boolean(saved.codexHelperPreview || legacyPreview)
  const provisional = preview || Boolean(saved.codexHelperSnapshot)
  const finalizes =
    reportsStatus && (provisional || saved.state === 'completed' || incoming.state === 'failed')
  return {
    sameCommand,
    legacyPreview,
    preview,
    provisional,
    finalizes,
    addsDuration,
    classifies: saved.name === 'shell' && incoming.name !== 'shell',
    shorter: cut.lessOutput(legacyPreview?.output ?? saved.output, incoming.output),
    accepted:
      (sameCommand || (sameTool && !saved.mcpApp)) && (saved.state === incoming.state || finalizes)
  }
}

/** Whether the whole incoming output starts with the saved output. */
export function extendsSavedOutput(
  before: AgentJournalToolCallItem['output'],
  after: AgentJournalToolCallItem['output']
): boolean {
  return Boolean(
    before &&
    after &&
    !after.truncated &&
    before.byteLength < after.byteLength &&
    payload.digestPayload(payload.utf8Head(after.head, before.byteLength)) === before.digest
  )
}

/** A turn end can mark a streaming command failed before Codex sends its final output. */
export function supersedesStreamingFailure(
  saved: AgentJournalToolCallItem,
  incoming: AgentJournalToolCallItem,
  shorter: boolean
): boolean {
  if (
    saved.state !== 'failed' ||
    saved.exitCode !== undefined ||
    saved.codexHelperTurnId !== undefined
  ) {
    return false
  }
  const addsOutput = Boolean(incoming.output) && (!shorter || incoming.state !== 'failed')
  return incoming.exitCode !== undefined || (addsOutput && isCommand(saved))
}
