import type Database from '../../../sqlite/sync-database'
import { sentFilesInFrame } from '#shared/bots/connectors/bot-sent-files'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { JournalWriterCommand } from '../writing/journal-writer-command'
import type { JournalWriterPublication } from '../writing/journal-writer-changes'
import { claimAgentSessionAttachmentsInTransaction } from '../../agent-session-attachments/agent-session-attachment-claims'
import { JournalGoalAttachmentInverse } from '../writing/journal-goal-attachment-inverse'

/** Durable claims commit with input writes; the live inverse is adopted only after acknowledgement. */
export function claimJournalSqlItemInputs(
  db: Database.Database,
  stateDirectory: string,
  command: JournalWriterCommand,
  publication: JournalWriterPublication
) {
  const { operation, target } = command
  const userItems = publication.items.filter(
    (item) => item.body.kind === 'message' && item.body.role === 'user'
  )
  const goals = new JournalGoalAttachmentInverse(target.sessionId)
  if (command.facts?.goals) {
    goals.adopt(command.facts.goals)
  }
  const referencedUploads = [...(publication.referencedUploads ?? [])]
  if (operation.kind !== 'item-claiming') {
    goals.acquired(new Set(referencedUploads), [])
  }
  if (operation.kind === 'item-claiming') {
    const itemId = agentJournalItemKey(operation.identity)
    const claim = claimAgentSessionAttachmentsInTransaction(db, {
      stateDirectory,
      sessionId: target.sessionId,
      body: operation.body,
      required: true,
      now: command.savedAt ?? Date.now()
    })
    goals.acquired(
      claim.referenced,
      claim.inserted,
      operation.body.sentAs === 'goal' ? itemId : undefined
    )
    referencedUploads.push(...claim.referenced)
  } else if (
    operation.kind === 'item' ||
    operation.kind === 'lifecycle' ||
    operation.kind === 'steps' ||
    operation.kind === 'prompt-mutate'
  ) {
    for (const item of userItems) {
      if (item.body.kind !== 'message' || item.body.role !== 'user' || goals.isLive(item.itemId)) {
        continue
      }
      const claim = claimAgentSessionAttachmentsInTransaction(db, {
        stateDirectory,
        sessionId: target.sessionId,
        body: item.body,
        required: false,
        now: command.savedAt ?? Date.now()
      })
      goals.acquired(claim.referenced, claim.inserted)
      referencedUploads.push(...claim.referenced)
    }
    // Files on a question's answer are new client references: a gone upload refuses the answer.
    if (operation.kind === 'prompt-mutate' && 'resolution' in operation.input) {
      const claim = claimAgentSessionAttachmentsInTransaction(db, {
        stateDirectory,
        sessionId: target.sessionId,
        body: { kind: 'question', resolution: operation.input.resolution },
        required: true,
        now: command.savedAt ?? Date.now()
      })
      goals.acquired(claim.referenced, claim.inserted)
      referencedUploads.push(...claim.referenced)
    }
    // Host-written files are best effort; a missing one only loses its preview.
    for (const { body } of publication.items) {
      const imageBody =
        body.kind === 'message' && body.role === 'assistant'
          ? {
              ...body,
              blocks: body.blocks.filter((block) => block.type === 'image-ref' && block.path)
            }
          : (body.kind === 'tool-call' &&
                (body.outputImagePaths?.length || body.readImagePaths?.length || body.mcpApp)) ||
              (body.kind === 'status' && sentFilesInFrame(body.providerFrame))
            ? body
            : null
      if (!imageBody || (imageBody.kind === 'message' && imageBody.blocks.length === 0)) {
        continue
      }
      const claim = claimAgentSessionAttachmentsInTransaction(db, {
        stateDirectory,
        sessionId: target.sessionId,
        body: imageBody,
        required: false,
        now: command.savedAt ?? Date.now()
      })
      goals.acquired(claim.referenced, claim.inserted)
      referencedUploads.push(...claim.referenced)
    }
  }
  return {
    referencedUploads,
    ...(operation.kind === 'item-claiming' || command.facts?.goals
      ? { goals: goals.snapshot() }
      : {})
  }
}
