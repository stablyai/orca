import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { signedInOrcaAccount } from '@/lib/signed-in-orca-account'
import { type BotHome, botHomeKey } from './bot-home-files'
import type { BotHomeFileWrite } from './use-bot-home-file'

/** An edit of SOUL.md that never reached the disk, and the owner's own texts the disk may hold instead. */
export type KeptSoulDraft = { draft: string; ownTexts: string[] }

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

/** The disk text a reopened draft builds on; one that isn't the owner's own shows as a conflict. */
export function keptSoulDraftBase({ draft, ownTexts }: KeptSoulDraft, disk: string): string {
  return ownTexts.includes(disk) ? disk : (ownTexts.find((text) => text !== draft) ?? disk)
}

export function forgetKeptSoulDraft(kept: KeptSoulDraft | null | undefined): void {
  for (const [key, entry] of keptDrafts) {
    if (entry === kept) {
      keptDrafts.delete(key)
    }
  }
}

/** Keeps the edit of a closed editor for the next one, until `write` turns out to have saved it. */
export function keepSoulDraftUnlessSaved(
  home: BotHome,
  kept: KeptSoulDraft,
  write: BotHomeFileWrite | Promise<BotHomeFileWrite> | null
): void {
  const key = draftKey(home, signedInOrcaAccount())
  keptDrafts.set(key, kept)
  void Promise.resolve(write).then((outcome) => {
    if (keptDrafts.get(key) !== kept) {
      return
    }
    if (outcome === 'saved') {
      keptDrafts.delete(key)
    } else if (outcome === 'changed-on-disk') {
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
  })
}
