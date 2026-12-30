// Keep RPC method imports from eagerly loading attachment-store filesystem dependencies.

import { randomUUID } from 'node:crypto'
import type { JournalWriterEffect } from '../agent-session-journal/journal-writer-effects'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionAttachmentStore } from './agent-session-attachment-store'

/** Requires every store upload `body` references and claims it for `sessionId`, through the journal
 *  writer that owns claims and sweeps; throws `AgentSessionAttachmentExpiredError` for a gone one. */
export type AgentSessionAttachmentClaimer = (
  sessionId: string,
  body: AgentJournalMessageItem
) => Promise<void>

type AttachmentHolder = (
  sessionId: string,
  body: AgentJournalMessageItem
) => Promise<(admitted: boolean) => Promise<void>>

let installedHolder: AttachmentHolder | null = null
let installedStore: AgentSessionAttachmentStore | null = null
let installedClaimer: AgentSessionAttachmentClaimer | null = null

export function setAgentSessionAttachmentStore(
  store: AgentSessionAttachmentStore | null,
  claimer: AgentSessionAttachmentClaimer | null = null
): void {
  installedHolder = null
  installedStore = store
  installedClaimer = store ? claimer : null
}

/** An ordinary claim is permanent. A held one is settled by the same writer after routing. */
export function setAgentSessionAttachmentWriter(
  store: AgentSessionAttachmentStore,
  write: (
    effect: Extract<JournalWriterEffect, { kind: 'claim' | 'settle-claim' }>
  ) => Promise<unknown>
): void {
  const claim = async (sessionId: string, body: AgentJournalMessageItem, holdId?: string) => {
    await write({
      kind: 'claim',
      claim: { sessionId, body, required: true, now: Date.now() },
      holdId
    })
  }
  setAgentSessionAttachmentStore(store, claim)
  installedHolder = async (sessionId, body) => {
    const holdId = randomUUID()
    await claim(sessionId, body, holdId)
    return async (admitted) => {
      await write({ kind: 'settle-claim', holdId, admitted })
    }
  }
}

export function getAgentSessionAttachmentHolder(): AttachmentHolder | null {
  return installedHolder
}

export function getAgentSessionAttachmentStore(): AgentSessionAttachmentStore | null {
  return installedStore
}

export function getAgentSessionAttachmentClaimer(): AgentSessionAttachmentClaimer | null {
  return installedClaimer
}

const uploadRemovalListeners = new Set<(uploadDir: string) => void>()

/** Notify removal attempts, including failures, so drafts recheck earlier preview availability. */
export function subscribeAgentSessionUploadRemoval(
  listener: (uploadDir: string) => void
): () => void {
  uploadRemovalListeners.add(listener)
  return () => uploadRemovalListeners.delete(listener)
}

export function publishAgentSessionUploadRemoval(uploadDir: string): void {
  uploadRemovalListeners.forEach((listener) => listener(uploadDir))
}
