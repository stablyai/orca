import { watch, type FSWatcher } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { isSafeAntigravityConversationId } from './antigravity-brain-paths'
import {
  applyAntigravityParentDirective,
  type DirectiveApplyContext
} from './antigravity-child-directive-handler'
import {
  parseParentMessage,
  type ParentTranscriptDirective
} from './antigravity-child-parent-directives'
import { readBoundedUserFile } from './antigravity-orca-home-config-sync'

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
  let watcher: FSWatcher | undefined
  let dirty = true
  const interrupted = () => ctx.isDisposed() || ctx.isPaused() || isParentTurnOpen?.()

  function close(): void {
    watcher?.close()
    watcher = undefined
    dirty = true
  }

  // agy creates the inbox lazily. Watch its nearest existing ancestor before taking the snapshot.
  function attach(): void {
    close()
    dirty = false
    for (const path of [dirname(messages), messages, pending]) {
      try {
        const target = path === messages ? 'undelivered' : 'messages'
        const next = watch(path, { persistent: false }, (_, file) => {
          if (!file || path === pending || file === target) {
            dirty = true
          }
        })
        next.on('error', () => next.close())
        watcher?.close()
        watcher = next
      } catch {
        break
      }
    }
  }

  async function reconcile(): Promise<void> {
    if (isParentTurnOpen?.() || !ctx.roster.hasChildInState('subagent', 'working')) {
      return close()
    }
    if (!dirty) {
      return
    }
    attach()
    const ids = await readdir(pending).catch(() => [])
    const notices: { directive: ParentTranscriptDirective; time: number }[] = []
    for (const id of ids) {
      if (interrupted()) {
        return close()
      }
      if (!isSafeAntigravityConversationId(id)) {
        continue
      }
      try {
        const bytes = await readBoundedUserFile(join(messages, `${id}.json`))
        const message = bytes && messageSchema.safeParse(JSON.parse(bytes.toString('utf8'))).data
        if (message && message.id === id && message.recipient === ctx.providerSessionId) {
          const directive = parseParentMessage(message.sender, message.content)
          if (directive) {
            notices.push({ directive, time: Date.parse(message.timestamp) })
          }
        }
      } catch {
        // A missing or malformed delivery must not hide sibling outcomes.
      }
    }
    for (const { directive } of notices.sort((a, b) => a.time - b.time)) {
      if (interrupted()) {
        return close()
      }
      await applyAntigravityParentDirective(ctx, directive)
    }
  }

  return { reconcile, close }
}
