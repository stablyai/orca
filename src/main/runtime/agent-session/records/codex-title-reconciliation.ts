import { createHash } from 'node:crypto'
import type { AgentSessionUserNameWrite } from './agent-session-record-conversation-name'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { isNativeLocalLocation } from '../../../../shared/execution-host/execution-host'
import { isAgentSessionConversationName } from '../../../../shared/agent-session/conversation-naming/agent-session-conversation-name'
import type {
  CodexTitleBaseline,
  CodexTitleChoice,
  CodexTitleConflict
} from '../../../../shared/agent-session/conversation-naming/codex-title-sync'

function digest(fields: string[]): string {
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex')
}

export function codexTitleSource(record: AgentSessionRecord) {
  const link = record.providerHandleChain.at(-1)
  const home = record.accountHome
  if (
    record.provider !== 'codex' ||
    link?.handle.agent !== 'codex' ||
    !isNativeLocalLocation(record.location) ||
    !('variable' in home) ||
    home.variable !== 'CODEX_HOME'
  ) {
    return null
  }
  const { nativeId: thread } = link.handle
  return {
    home: home.path,
    thread,
    linkId: link.linkId,
    key: digest([home.path, thread])
  }
}

export type CodexTitlePublication = {
  source: string
  linkId: string
  name: string
  revision: number
}

function advanceCodexTitleRevision(record: AgentSessionRecord): AgentSessionRecord {
  return { ...record, codexTitleRevision: (record.codexTitleRevision ?? 0) + 1 }
}

export function codexTitleComparison(
  record: AgentSessionRecord,
  source: string
): CodexTitleBaseline | null {
  const base = record.codexTitleBaseline
  if (
    base?.source === source &&
    isAgentSessionConversationName(base.local) &&
    isAgentSessionConversationName(base.external)
  ) {
    return base
  }
  const origin = record.codexTitleRenameOrigin
  return origin?.source === source && isAgentSessionConversationName(origin.name)
    ? { source, local: origin.name, external: origin.name }
    : null
}

export function recordCodexTitleRename(
  previous: AgentSessionRecord,
  next: AgentSessionRecord,
  write: AgentSessionUserNameWrite
): AgentSessionRecord {
  if (previous.provider !== 'codex' || next === previous) {
    return next
  }
  const updated = advanceCodexTitleRevision(next)
  if (updated.conversationNameSource !== 'user') {
    delete updated.codexTitleRenameOrigin
  } else if (
    write === 'rename' &&
    previous.conversationName &&
    previous.conversationName !== next.conversationName
  ) {
    const source = codexTitleSource(next)
    if (source && !codexTitleComparison(previous, source.key)) {
      // A focus read may race the first publication. Keep the replaced name without confirming a write.
      updated.codexTitleRenameOrigin = { source: source.key, name: previous.conversationName }
    }
  }
  return updated
}

export function matchesCodexTitlePublication(
  record: AgentSessionRecord,
  publication: CodexTitlePublication
): boolean {
  const source = codexTitleSource(record)
  return (
    source?.key === publication.source &&
    source.linkId === publication.linkId &&
    record.conversationNameSource === 'user' &&
    record.conversationName === publication.name &&
    (record.codexTitleRevision ?? 0) === publication.revision
  )
}

export function confirmCodexTitlePublication(
  record: AgentSessionRecord,
  publication: CodexTitlePublication
): AgentSessionRecord {
  if (!matchesCodexTitlePublication(record, publication)) {
    return record
  }
  const { name, source } = publication
  const baseline = record.codexTitleBaseline
  if (baseline?.source === source && baseline.local === name && baseline.external === name) {
    return record
  }
  const next = { ...record, codexTitleBaseline: { source, local: name, external: name } }
  delete next.codexTitleRenameOrigin
  return next
}

export type CodexTitleObservation = {
  source: string
  external: string
  choice?: CodexTitleChoice
}

export type CodexTitleCommand =
  | { kind: 'sync-codex-title'; observation: CodexTitleObservation }
  | { kind: 'confirm-codex-title-publication'; publication: CodexTitlePublication }

export function reconcileCodexTitle(
  record: AgentSessionRecord,
  observation: CodexTitleObservation
): { record: AgentSessionRecord; conflict: CodexTitleConflict | null } {
  const { source, external, choice } = observation
  if (codexTitleSource(record)?.key !== source) {
    if (choice) {
      throw new Error('The Codex title conflict has changed.')
    }
    return { record, conflict: null }
  }
  const base = codexTitleComparison(record, source)
  const local = record.conversationName
  const userNamed = record.conversationNameSource === 'user' && !!local
  const localChanged = userNamed && (!base || local !== base.local)
  const externalChanged = !!base && external !== base.external
  let name = localChanged || (userNamed && !externalChanged) ? local : external
  if (localChanged && externalChanged && local !== external) {
    const token = digest([
      record.sessionId,
      source,
      String(record.codexTitleRevision ?? 0),
      base.local,
      base.external,
      local,
      external
    ])
    if (choice?.token !== token) {
      return { record, conflict: { local, external, token } }
    }
    name = choice.keep === 'local' ? local : external
  } else if (choice) {
    throw new Error('The Codex title conflict has changed.')
  } else if (base && localChanged && !externalChanged && local !== external) {
    // Keep the last agreed pair until this local edit reaches Codex.
    return { record, conflict: null }
  }
  if (
    base?.local === name &&
    base === record.codexTitleBaseline &&
    base.external === external &&
    userNamed &&
    local === name
  ) {
    return { record, conflict: null }
  }
  const next: AgentSessionRecord = {
    ...record,
    conversationName: name,
    conversationNameSource: 'user',
    codexTitleBaseline: { source, local: name, external }
  }
  delete next.codexTitleRenameOrigin
  return {
    record: choice || !userNamed || local !== name ? advanceCodexTitleRevision(next) : next,
    conflict: null
  }
}
