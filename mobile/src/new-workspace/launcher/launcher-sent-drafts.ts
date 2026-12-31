import * as z from 'zod'
import {
  loadDurableDraftFields,
  persistDurableDraftFields,
  readDurableDraftFields,
  updateDurableDraftField
} from '../../drafts/durable-draft-fields'
import { recordTerminalInputHistory } from '../../terminal/history/terminal-input-history'
import { uncertainCreateMessage } from '../creation/runtime/new-workspace-create-copy'
import { WORKTREE_CREATE_TIMEOUT_MS } from '../creation/workspace-create-timeout'
import type { ComposerSourceState } from '../source-selection/use-composer-source-state'
import { isLauncherSourceInUse, restoreLauncherSource } from './launcher-restored-source'

type DraftRow = { key: string; hostId: string | undefined }
export type LauncherDraftText = { prompt: string; note: string; attachments: string }

const sentDraftsSchema = z.array(
  z.object({
    id: z.string(),
    at: z.number(),
    project: z.string().optional(),
    place: z.string().optional(),
    prompt: z.string(),
    note: z.string(),
    attachments: z.string()
  })
)
type SentDraft = z.infer<typeof sentDraftsSchema>[number]

export type LauncherSend = {
  /** Puts back what the workspace didn't get, with what to say when the launcher next shows. */
  finish: (result: { restore?: 'all' | 'prompt'; notice?: string }) => Promise<void>
}

/** Sends this process is still waiting on; any other old one was cut off with its app or page. */
const waiting = new Set<string>()
const restoredProjects = new Set<(key: string) => void>()

export function onLauncherProjectRestored(listener: (key: string) => void): () => void {
  restoredProjects.add(listener)
  return () => void restoredProjects.delete(listener)
}

const deferred = new Map<string, Set<() => void>>()

function applyDeferred(key: string): void {
  const pending = deferred.get(key)
  deferred.delete(key)
  pending?.forEach((apply) => apply())
}

function readSent(saved: string): SentDraft[] {
  try {
    return saved ? sentDraftsSchema.parse(JSON.parse(saved)) : []
  } catch {
    return []
  }
}

const savedSent = (sent: readonly SentDraft[]) => (sent.length ? JSON.stringify(sent) : '')

function joinAttachments(sent: string, current: string): string {
  if (!sent || !current) {
    return sent || current
  }
  try {
    return JSON.stringify([...JSON.parse(sent), ...JSON.parse(current)])
  } catch {
    return current
  }
}

export function hasDraftContent(fields: Readonly<Record<string, string>>): boolean {
  return Boolean(fields.prompt?.trim() || fields.note?.trim() || fields.attachments)
}

function putBack(
  { key, hostId }: DraftRow,
  sent: SentDraft,
  what: 'all' | 'prompt',
  source?: ComposerSourceState | null
): void {
  const current = readDurableDraftFields(key)
  const hasText = sent.prompt.trim() || sent.attachments || (what === 'all' && sent.note.trim())
  const unused = !current.project && !hasDraftContent(current)
  const restorable = isLauncherSourceInUse(key) ? null : source
  if (restorable && unused) {
    restoreLauncherSource(key, restorable)
  }
  // A branch or issue means nothing in another project.
  if ((hasText || restorable) && sent.project && unused) {
    updateDurableDraftField(key, 'project', sent.project, hostId)
    updateDurableDraftField(key, 'place', sent.place ?? '', hostId)
    restoredProjects.forEach((listener) => listener(key))
  }
  // Something typed since is kept after it.
  const before = (text: string) => (current: string) =>
    [text, current].filter((part) => part.trim()).join('\n\n')
  updateDurableDraftField(key, 'prompt', before(sent.prompt), hostId)
  updateDurableDraftField(
    key,
    'attachments',
    (current) => joinAttachments(sent.attachments, current),
    hostId
  )
  if (what === 'all') {
    updateDurableDraftField(key, 'note', before(sent.note), hostId)
  }
}

/** Takes the text out of the launcher so it can't be sent twice, keeping a copy until the create answers. */
export function sendLauncherDraft(
  row: DraftRow,
  text: LauncherDraftText,
  project = readDurableDraftFields(row.key).project,
  source?: ComposerSourceState | null,
  /** The workspace it starts in; empty for a new one. */
  place?: string
): LauncherSend {
  const { key, hostId } = row
  const sent: SentDraft = {
    ...text,
    project,
    place,
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
    at: Date.now()
  }
  waiting.add(sent.id)
  updateDurableDraftField(
    key,
    'sending',
    (current) => savedSent([...readSent(current), sent]),
    hostId
  )
  for (const field of ['prompt', 'note', 'attachments'] as const) {
    if (text[field]) {
      updateDurableDraftField(
        key,
        field,
        (current) => (current === text[field] ? '' : current),
        hostId
      )
    }
  }
  // A project picked after this point belongs to the next draft, even before typing.
  if (sent.project && !hasDraftContent(readDurableDraftFields(key))) {
    updateDurableDraftField(key, 'project', '', hostId)
    updateDurableDraftField(key, 'place', '', hostId)
  }
  let finished = false
  return {
    finish: async ({ restore, notice }) => {
      if (finished) {
        return
      }
      finished = true
      // Another screen may have used the launcher since it closed here.
      const apply = () => {
        updateDurableDraftField(
          key,
          'sending',
          (current) => savedSent(readSent(current).filter(({ id }) => id !== sent.id)),
          hostId
        )
        if (restore) {
          putBack(row, sent, restore, restore === 'all' ? source : null)
        } else if (sent.prompt.trim()) {
          recordTerminalInputHistory(sent.prompt.trim(), 'chat')
        }
        if (notice) {
          updateDurableDraftField(
            key,
            'notice',
            (current) => [current, notice].filter(Boolean).join('\n'),
            hostId
          )
        }
        waiting.delete(sent.id)
      }
      if (!(await loadDurableDraftFields(key, hostId, 'retry'))) {
        const pending = deferred.get(key) ?? new Set()
        pending.add(apply)
        deferred.set(key, pending)
        return
      }
      applyDeferred(key)
      apply()
      await persistDurableDraftFields(key)
    }
  }
}

/** Brings back a send whose answer never came, as when the app was closed during the create. */
export function recoverCutOffSends(row: DraftRow): number | undefined {
  const { key, hostId } = row
  applyDeferred(key)
  let retryIn: number | undefined
  const cutOff: SentDraft[] = []
  updateDurableDraftField(
    key,
    'sending',
    (current) => {
      const kept: SentDraft[] = []
      for (const sent of readSent(current)) {
        const remaining = sent.at + WORKTREE_CREATE_TIMEOUT_MS - Date.now()
        if (waiting.has(sent.id)) {
          kept.push(sent)
        } else if (remaining > 0) {
          kept.push(sent)
          retryIn = Math.min(retryIn ?? WORKTREE_CREATE_TIMEOUT_MS, remaining)
        } else {
          cutOff.push(sent)
        }
      }
      return cutOff.length ? savedSent(kept) : current
    },
    hostId
  )
  for (const sent of cutOff) {
    putBack(row, sent, 'all')
  }
  if (cutOff.length) {
    updateDurableDraftField(
      key,
      'notice',
      (current) => [current, uncertainCreateMessage(false)].filter(Boolean).join('\n'),
      hostId
    )
  }
  return retryIn
}
