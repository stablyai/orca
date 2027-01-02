import * as z from 'zod'
import {
  loadDurableDraftFields,
  persistDurableDraftFields,
  readDurableDraftFields,
  updateDurableDraftField
} from '../../drafts/durable-draft-fields'
import { translate } from '../../i18n/mobile-i18n'
import { recordTerminalInputHistory } from '../../terminal/history/terminal-input-history'
import { uncertainCreateMessage } from '../creation/runtime/new-workspace-create-copy'
import { WORKTREE_CREATE_TIMEOUT_MS } from '../creation/workspace-create-timeout'
import type { ComposerSourceState } from '../source-selection/use-composer-source-state'
import { isLauncherSourceInUse, restoreLauncherSource } from './launcher-restored-source'
import {
  flushLauncherStart,
  forgetEarlierLauncherStart,
  releaseLauncherStartId
} from './launcher-start-id'

type DraftRow = { key: string; hostId: string | undefined }
export type LauncherDraftText = { prompt: string; note: string; attachments: string }

const sentDraftsSchema = z.array(
  z.object({
    id: z.string(),
    at: z.number(),
    project: z.string().optional(),
    place: z.string().optional(),
    /** Saved until the computer is asked: cut off before that, it can't have started anything. */
    unasked: z.literal(true).optional(),
    prompt: z.string(),
    note: z.string(),
    attachments: z.string()
  })
)
type SentDraft = z.infer<typeof sentDraftsSchema>[number]

export type LauncherSend = {
  /** Before the request goes out: from here the app closing leaves it uncertain. */
  ask: () => Promise<void>
  /** Puts back what the workspace didn't get, with what to say when the launcher next shows.
   *  `from` names the workspace it was for, said when the text can't take it back there. */
  finish: (result: {
    restore?: 'all' | 'prompt'
    notice?: string
    from?: string
    /** The saved start id this answer used up. */
    spentStartId?: string
  }) => Promise<void>
}

/** Sends this process is still waiting on; any other old one was cut off with its app or page. */
const waiting = new Set<string>()
const restoredProjects = new Set<(key: string) => void>()

export function onLauncherProjectRestored(listener: (key: string) => void): () => void {
  restoredProjects.add(listener)
  return () => void restoredProjects.delete(listener)
}

const deferred = new Map<string, Set<() => Promise<void> | undefined>>()

function applyDeferred(key: string): Promise<void>[] {
  const pending = deferred.get(key)
  deferred.delete(key)
  const flushes: Promise<void>[] = []
  pending?.forEach((apply) => {
    const flush = apply()
    if (flush) {
      flushes.push(flush)
    }
  })
  return flushes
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
): { placed: boolean } {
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
  const { project, place } = readDurableDraftFields(key)
  return { placed: !sent.place || (project === sent.project && place === sent.place) }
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
    unasked: true,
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
  if (text.prompt.trim()) {
    forgetEarlierLauncherStart(key)
  }
  // A project picked after this point belongs to the next draft, even before typing.
  if (sent.project && !hasDraftContent(readDurableDraftFields(key))) {
    updateDurableDraftField(key, 'project', '', hostId)
    updateDurableDraftField(key, 'place', '', hostId)
  }
  let finished = false
  return {
    ask: async () => {
      updateDurableDraftField(
        key,
        'sending',
        (current) =>
          savedSent(
            readSent(current).map((entry) =>
              entry.id === sent.id ? { ...entry, unasked: undefined } : entry
            )
          ),
        hostId
      )
      await Promise.all([persistDurableDraftFields(key), flushLauncherStart(key)])
    },
    finish: async ({ restore, notice, from, spentStartId }) => {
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
        const releaseStart = spentStartId ? releaseLauncherStartId(key, spentStartId) : undefined
        let said = notice
        if (restore) {
          const { placed } = putBack(row, sent, restore, restore === 'all' ? source : null)
          said = notice && from && !placed ? `${from}: ${notice}` : notice
        } else if (sent.prompt.trim()) {
          recordTerminalInputHistory(sent.prompt.trim(), 'chat')
        }
        if (said) {
          updateDurableDraftField(
            key,
            'notice',
            (current) => [current, said].filter(Boolean).join('\n'),
            hostId
          )
        }
        waiting.delete(sent.id)
        return releaseStart
      }
      if (!(await loadDurableDraftFields(key, hostId, 'retry'))) {
        const pending = deferred.get(key) ?? new Set()
        pending.add(apply)
        deferred.set(key, pending)
        return
      }
      const deferredFlushes = applyDeferred(key)
      const releaseStart = apply()
      await Promise.all([persistDurableDraftFields(key), releaseStart, ...deferredFlushes])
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
        } else if (remaining > 0 && !sent.unasked) {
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
  const uncertain = new Set(
    cutOff
      .filter(({ unasked }) => !unasked)
      .map(({ place }) =>
        place
          ? translate(
              'newWorkspace.launcher.mayHaveOpened',
              'It may have opened. Check that workspace before trying again.'
            )
          : uncertainCreateMessage(false)
      )
  )
  if (uncertain.size) {
    updateDurableDraftField(
      key,
      'notice',
      (current) => [current, ...uncertain].filter(Boolean).join('\n'),
      hostId
    )
  }
  return retryIn
}
