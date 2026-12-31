import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { type BotHome, botHomeKey } from './bot-home-files'
import type { BotHomeFile, BotHomeFileWrite } from './use-bot-home-file'

/** An owner's text of SOUL.md, held from its first keystroke until the disk has it. */
type SoulEdit = {
  draft: string
  /** The disk text the draft builds on. */
  base: string
  /** The last save on its way; earlier ones finish before it. */
  saving: { text: string; done: Promise<BotHomeFileWrite> } | null
  /** The window stayed open over this text once; typing or closing the editor forgets it. */
  stoppedClose?: boolean
}

// Boxed, so a save still running after "Use theirs" can't change a newer edit under the same key.
const held = new Map<string, { edit: SoulEdit }>()
const editors = new Set<{ key: string; changed: () => void }>()

/** One bot on one host under one account, signed out being one too; a folder alone can later hold another bot. */
export function soulEditKey(home: BotHome, account: string | null): string {
  return [botHomeKey(home), home.bot.folderWorkspaceId, account ?? ''].join('\0')
}

export function soulEditAt(key: string): SoulEdit | undefined {
  return held.get(key)?.edit
}

export function subscribeToSoulEdits(key: string, changed: () => void): () => void {
  const editor = { key, changed }
  editors.add(editor)
  return () => editors.delete(editor)
}

function notify(): void {
  editors.forEach(({ changed }) => changed())
}

export function dropSoulEdit(key: string): void {
  held.delete(key)
  notify()
}

function change(entry: { edit: SoulEdit }, next: Partial<SoulEdit>): void {
  entry.edit = { ...entry.edit, ...next }
  notify()
}

export function typeSoul(key: string, draft: string, disk: string): void {
  const entry = held.get(key) ?? { edit: { draft, base: disk, saving: null } }
  held.set(key, entry)
  change(entry, { draft, stoppedClose: false })
}

/** Whether to keep the window open over text the file doesn't have: once, so its owner sees why. */
export function stopFirstClose(key: string): boolean {
  const entry = held.get(key)
  if (!entry || entry.edit.stoppedClose) {
    return false
  }
  change(entry, { stoppedClose: true })
  return true
}

/** Saves the draft after the saves that still run; `over` is someone else's text the owner chose to replace. */
export async function saveSoulEdit(
  key: string,
  write: BotHomeFile['write'],
  over?: string
): Promise<BotHomeFileWrite> {
  const entry = held.get(key)
  if (!entry) {
    return 'saved'
  }
  const { draft, saving } = entry.edit
  if (over === undefined && saving?.text === draft) {
    return saving.done
  }
  const run = async (): Promise<BotHomeFileWrite> => {
    await saving?.done
    const outcome = await write(draft, over ?? entry.edit.base)
    change(entry, {
      ...(outcome === 'saved' && { base: draft }),
      ...(entry.edit.saving?.done === done && { saving: null })
    })
    if (
      outcome === 'saved' &&
      !entry.edit.saving &&
      entry.edit.draft === draft &&
      held.get(key) === entry
    ) {
      dropSoulEdit(key)
    }
    return outcome
  }
  const done = run()
  change(entry, { saving: { text: draft, done } })
  return done
}

/** Saves the edit of a closing editor; one that meets someone else's text stays for the next editor. */
export async function leaveSoulEdit(key: string, write: BotHomeFile['write']): Promise<void> {
  const entry = held.get(key)
  if (entry) {
    change(entry, { stoppedClose: false })
  }
  const outcome = await saveSoulEdit(key, write)
  if (outcome === 'changed-on-disk' && held.has(key) && ![...editors].some((e) => e.key === key)) {
    toast.warning(
      translate('settings.bots.fileChangedOnDisk', '{{file}} changed on disk.', {
        file: 'SOUL.md'
      }),
      {
        description: translate(
          'settings.bots.soulEditKept',
          'Your edit is kept. Open Soul again to save it.'
        )
      }
    )
  }
}
