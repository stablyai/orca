import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { signedInOrcaAccount } from '@/lib/signed-in-orca-account'
import { type BotHome, botHomeKey } from './bot-home-files'
import type { BotHomeFileWrite } from './use-bot-home-file'

/** How a save ended, the owner's own text the disk holds after it, and a text whose failed save may still have landed. */
export type SoulWrite = { outcome: BotHomeFileWrite; own: string; maybe?: string }

/** An edit of SOUL.md that has not reached the disk, the disk text it builds on, and its save while that still runs. */
export type KeptSoulDraft = { draft: string; base: string; landing: Promise<SoulWrite> | null }

const keptDrafts = new Map<string, KeptSoulDraft>()

/** One bot on one host under one account; a folder alone can later hold another bot. */
function draftKey(home: BotHome, account: string | null): string {
  return [botHomeKey(home), home.bot.folderWorkspaceId, account ?? ''].join('\0')
}

/** Text kept while signed out has no account, so it still shows after a sign-in. */
export function keptSoulDraft(home: BotHome): KeptSoulDraft | undefined {
  return (
    keptDrafts.get(draftKey(home, signedInOrcaAccount())) ?? keptDrafts.get(draftKey(home, null))
  )
}

export function forgetKeptSoulDraft(kept: KeptSoulDraft | null | undefined): void {
  for (const [key, entry] of keptDrafts) {
    if (entry === kept) {
      keptDrafts.delete(key)
    }
  }
}

function warnKeptOverConflict(): void {
  toast.warning(
    translate('settings.bots.fileChangedOnDisk', '{{file}} changed on disk.', { file: 'SOUL.md' }),
    {
      description: translate(
        'settings.bots.soulEditKept',
        'Your edit is kept. Open Soul again to save it.'
      )
    }
  )
}

/** Keeps the edit of a closed editor for the next one, until its save lands. */
export async function keepSoulDraftUntilSaved(
  home: BotHome,
  account: string | null,
  kept: KeptSoulDraft
): Promise<void> {
  const key = draftKey(home, account)
  keptDrafts.set(key, kept)
  // Without a save, a conflict was open.
  const write = await kept.landing
  if (write) {
    // An undo builds on the text it undoes, or it would look saved.
    kept.base = kept.draft === write.own ? (write.maybe ?? write.own) : write.own
    kept.landing = null
  }
  if (keptDrafts.get(key) !== kept) {
    return
  }
  if (kept.draft === kept.base) {
    keptDrafts.delete(key)
  } else if (!write || write.outcome === 'changed-on-disk') {
    warnKeptOverConflict()
  }
}
