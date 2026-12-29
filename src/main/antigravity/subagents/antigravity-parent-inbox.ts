import { access, readdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { isFileMissing } from '#shared/errors/errno-code'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import {
  FileTooLargeError,
  NOT_A_REGULAR_FILE_MESSAGE
} from '../../filesystem/local-file-io/local-regular-file-read'
import {
  watchDirectoryEntries,
  type DirectoryEntryWatch
} from '../../filesystem/directory-entry-watch'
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
  let watcher: DirectoryEntryWatch | undefined
  let watchedPath: string | undefined
  let dirty = true
  let seen = new Set<string>()
  const interrupted = () => ctx.isDisposed() || ctx.isPaused() || isParentTurnOpen?.()

  function close(): void {
    watcher?.close()
    watcher = undefined
    dirty = true
    seen.clear()
  }

  // agy creates the inbox lazily. Watch its nearest existing ancestor before taking the snapshot.
  async function attach(): Promise<void> {
    dirty = false
    let path: string | undefined
    for (const dir of [dirname(messages), messages, pending]) {
      if (
        !(await access(dir).then(
          () => true,
          () => false
        ))
      ) {
        break
      }
      path = dir
    }
    if (watcher && path === watchedPath) {
      return
    }
    watcher?.close()
    watcher = undefined
    watchedPath = path
    if (!path) {
      return
    }
    const next = watchDirectoryEntries(
      path,
      path === pending ? 'any' : [path === messages ? 'undelivered' : 'messages'],
      () => {
        if (watcher === next) {
          dirty = true
        }
      },
      (wasLive) => {
        if (watcher === next) {
          watcher = undefined
          dirty = wasLive
        }
      }
    )
    watcher = next
    await next.ready
  }

  async function reconcile(): Promise<void> {
    if (isParentTurnOpen?.() || !ctx.roster.hasChildInState('subagent', 'working')) {
      return close()
    }
    if (dirty) {
      await attach()
      if (interrupted()) {
        return close()
      }
    } else if (watcher) {
      return
    }
    let ids: string[]
    try {
      ids = await readdir(pending)
    } catch (error) {
      if (!isFileMissing(error)) {
        dirty = true
      }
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
        dirty = true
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
