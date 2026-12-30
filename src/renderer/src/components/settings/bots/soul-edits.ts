import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { type BotHome, botHomeKey } from './bot-home-files'
import type { BotHomeFile, BotHomeFileWrite } from './use-bot-home-file'

/** An owner's text of SOUL.md, here from its first keystroke until the disk is known to hold it. */
export type SoulEdit = {
  draft: string
  /** The disk text the draft builds on. */
  base: string
  /** Texts being saved, in order. */
  queued: string[]
  /** Texts whose save failed, which can still have reached the disk. */
  maybe: string[]
  /** The last queued save. */
  saving: Promise<BotHomeFileWrite> | null
}

/** Keeps its identity while its edit changes and while it moves to the account that opens it. */
type Held = { edit: SoulEdit }

/** Where one account's edit of one bot's soul is held, and where one typed while signed out is. */
export type SoulEditPlace = { own: string; signedOut: string }

const held = new Map<string, Held>()
const editors = new Set<{ own: string; changed: () => void }>()

/** One bot on one host under one account; a folder alone can later hold another bot. */
export function soulEditPlace(home: BotHome, account: string | null): SoulEditPlace {
  const bot = [botHomeKey(home), home.bot.folderWorkspaceId]
  return { own: [...bot, account ?? ''].join('\0'), signedOut: [...bot, ''].join('\0') }
}

/** Text typed while signed out has no account, so it still shows after a sign-in. */
function heldAt({ own, signedOut }: SoulEditPlace): Held | undefined {
  return held.get(own) ?? held.get(signedOut)
}

export function soulEditAt(place: SoulEditPlace): SoulEdit | undefined {
  return heldAt(place)?.edit
}

export function subscribeToSoulEdits(own: string, changed: () => void): () => void {
  const editor = { own, changed }
  editors.add(editor)
  return () => editors.delete(editor)
}

function notify(): void {
  editors.forEach(({ changed }) => changed())
}

function keyOf(entry: Held): string | undefined {
  return [...held].find(([, other]) => other === entry)?.[0]
}

function change(entry: Held, next: Partial<SoulEdit>): void {
  entry.edit = { ...entry.edit, ...next }
  const { draft, base, queued, maybe } = entry.edit
  const key = keyOf(entry)
  if (key !== undefined && draft === base && queued.length === 0 && maybe.length === 0) {
    held.delete(key)
  }
  notify()
}

/** Makes text typed while signed out the edit of the account that shows it. */
export function claimSoulEdit({ own, signedOut }: SoulEditPlace): void {
  const entry = held.get(signedOut)
  if (entry && !held.has(own)) {
    held.delete(signedOut)
    held.set(own, entry)
    notify()
  }
}

export function typeSoul(place: SoulEditPlace, draft: string, disk: string): void {
  let entry = heldAt(place)
  if (!entry) {
    entry = { edit: { draft: disk, base: disk, queued: [], maybe: [], saving: null } }
    held.set(place.own, entry)
  }
  change(entry, { draft })
}

export function dropSoulEdit(place: SoulEditPlace): void {
  const entry = heldAt(place)
  const key = entry && keyOf(entry)
  if (key !== undefined) {
    held.delete(key)
    notify()
  }
}

/** Whether someone else wrote `disk` under the edit. */
export function isSoulConflict(edit: SoulEdit, disk: string): boolean {
  return ![edit.base, edit.draft, ...edit.queued, ...edit.maybe].includes(disk)
}

/** Builds the edit on `disk`: a text of the owner's found there, or someone else's the owner writes over. */
export function rebaseSoulEdit(place: SoulEditPlace, disk: string): void {
  const entry = heldAt(place)
  if (entry) {
    change(entry, { base: disk, maybe: [] })
  }
}

function saveHeld(entry: Held, write: BotHomeFile['write']): Promise<BotHomeFileWrite> {
  const { draft, queued, saving } = entry.edit
  if (saving && draft === queued.at(-1)) {
    return saving
  }
  const run: Promise<BotHomeFileWrite> = (saving ?? Promise.resolve()).then(async () => {
    const outcome = await write(draft, entry.edit.base)
    const { edit } = entry
    change(entry, {
      queued: edit.queued.slice(1),
      saving: edit.saving === run ? null : edit.saving,
      ...(outcome === 'saved' && { base: draft, maybe: [] }),
      ...(outcome === 'failed' && { maybe: [...edit.maybe, draft] })
    })
    return outcome
  })
  change(entry, { queued: [...queued, draft], saving: run })
  return run
}

/** Saves the draft after the saves that still run, unless the last of them has it. */
export async function saveSoulEdit(
  place: SoulEditPlace,
  write: BotHomeFile['write']
): Promise<BotHomeFileWrite> {
  const entry = heldAt(place)
  return entry ? saveHeld(entry, write) : 'saved'
}

/** Saves the edit of a closing editor; one that meets someone else's text stays for the next editor. */
export async function leaveSoulEdit(
  place: SoulEditPlace,
  disk: string,
  write: BotHomeFile['write']
): Promise<void> {
  const entry = heldAt(place)
  if (!entry) {
    return
  }
  const { edit } = entry
  const conflict = isSoulConflict(edit, disk)
  const outcome = await (conflict ? edit.saving : saveHeld(entry, write))
  const key = keyOf(entry)
  const shown = [...editors].some(({ own }) => own === key)
  const refused = outcome === null || outcome === 'changed-on-disk'
  if (key !== undefined && !shown && refused) {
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
