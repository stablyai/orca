import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import {
  FileTooLargeError,
  NOT_A_REGULAR_FILE_MESSAGE
} from '../../filesystem/local-file-io/local-regular-file-read'
import { isSafeAntigravityConversationId } from '../transcripts/antigravity-brain-paths'
import {
  applyAntigravityParentDirective,
  type DirectiveApplyContext
} from './antigravity-child-directive-handler'
import {
  parseParentMessage,
  type ParentTranscriptDirective
} from './antigravity-child-parent-directives'
import { readBoundedUserFile } from '../orca-home/antigravity-orca-home-config-sync'

const messageSchema = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    recipient: z.string(),
    sender: z.string(),
    timestamp: z.string(),
    content: z.string()
  })
)

export function createParentInbox(ctx: DirectiveApplyContext, isParentTurnOpen?: () => boolean) {
  const messages = join(ctx.brainDir, ctx.providerSessionId, '.system_generated', 'messages')
  const pending = join(messages, 'undelivered')
  let seen = new Set<string>()
  const interrupted = () => ctx.isDisposed() || ctx.isPaused() || isParentTurnOpen?.()

  function close(): void {
    seen.clear()
  }

  async function reconcile(): Promise<void> {
    if (isParentTurnOpen?.() || !ctx.roster.hasChildInState('subagent', 'working')) {
      return close()
    }
    let ids: string[]
    try {
      ids = await readdir(pending)
    } catch {
      return
    }
    const handled = new Set(ids)
    const notices: { directive: ParentTranscriptDirective; time: number }[] = []
    for (const id of ids) {
      if (interrupted()) {
        return close()
      }
      if (seen.has(id) || !isSafeAntigravityConversationId(id)) {
        continue
      }
      try {
        const bytes = await readBoundedUserFile(join(messages, `${id}.json`))
        const message = bytes && messageSchema.parse(JSON.parse(bytes.toString('utf8')))
        if (!message || message.id !== id || message.recipient !== ctx.providerSessionId) {
          continue
        }
        const [directive] = parseParentMessage({ sender: message.sender, body: message.content })
        const time = Date.parse(message.timestamp)
        if (directive && Number.isFinite(time)) {
          notices.push({ directive, time })
        }
      } catch (error) {
        if (
          error instanceof SyntaxError ||
          error instanceof z.ZodError ||
          error instanceof FileTooLargeError ||
          (error instanceof Error && error.message === NOT_A_REGULAR_FILE_MESSAGE)
        ) {
          continue
        }
        handled.delete(id)
      }
    }
    for (const { directive, time } of notices.sort((a, b) => a.time - b.time)) {
      if (interrupted()) {
        return close()
      }
      if ('id' in directive && (ctx.roster.get(directive.id)?.workStartedAt ?? 0) > time) {
        continue
      }
      await applyAntigravityParentDirective(ctx, directive, time)
    }
    if (!interrupted()) {
      seen = handled
    }
  }

  return { reconcile, close }
}
