// Saving the setup's app key, and importing it by hand when Orca didn't pick it up.
import type { GoogleSetupRun } from '#shared/google/google-setup-run'
import type React from 'react'
import {
  KEPT_PROMPT_VIEWS,
  useNativeChatViewGuard
} from '../../../native-chat/pane/ownership/native-chat-view-memory'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { botTarget, type BotRef } from '@/lib/bot-hosts'
import type { GoogleSetupKeyCandidate } from '#shared/rpc-contract/google-setup-params'
import { errorMessage } from '#shared/errors/error-message'
import { importGoogleApp, refreshGoogle } from '../google-connect-client'
import { googleKeyRefusalHeadline } from '../google-copy'
import { useGoogleKeyWatchError } from '../use-capture-google-key'
import { useGoogleClientFile } from '../use-google-client-file'
import { answerGoogleSetup, importGoogleSetupKeyOnHost } from './google-setup-run-store'

export async function saveGoogleSetupKey(
  bot: BotRef,
  text: string,
  run: GoogleSetupRun
): Promise<void> {
  await importGoogleApp(botTarget(bot), text, run).catch((error: unknown) => {
    throw new Error(googleKeyRefusalHeadline(errorMessage(error)))
  })
  await answerGoogleSetup(bot, 'step', ['done', 'client'], run.id)
}

const NO_CANDIDATES: readonly GoogleSetupKeyCandidate[] = []

/** For a key Orca didn't pick up (saved elsewhere, or the download went missed): import it by hand. */
export function GoogleSetupKeyImport({
  bot,
  run
}: {
  bot: BotRef
  run: GoogleSetupRun
}): React.JSX.Element {
  const t = useTranslate()
  const [watchError] = useGoogleKeyWatchError(run.id, run.mode)
  // The key step card's own guard, so its Done, Take over and imports wait for each other.
  const [busy, setBusy, isBusy] = useNativeChatViewGuard(
    `google-setup-step:${run.id}:client`,
    false
  )
  const importWith = (work: () => Promise<unknown>): void => {
    if (isBusy()) {
      return
    }
    setBusy(true)
    void work()
      .catch((error: unknown) => toast.error(errorMessage(error)))
      .finally(() => setBusy(false))
  }
  // Files on the bot's host that it can't tell apart: the owner picks one. Kept with the chat tab, so a host reply
  // landing while the chat is switched away still offers them on return.
  const [candidates, setCandidates] = useNativeChatViewGuard<readonly GoogleSetupKeyCandidate[]>(
    `google-key-candidates:${run.id}`,
    NO_CANDIDATES,
    KEPT_PROMPT_VIEWS
  )
  const fromHost = async (picked?: GoogleSetupKeyCandidate): Promise<boolean> => {
    const reply = await importGoogleSetupKeyOnHost(bot, run.id, picked)
    setCandidates(
      reply && !reply.found && reply.candidates.length > 0 ? reply.candidates : NO_CANDIDATES
    )
    if (reply?.found) {
      await refreshGoogle(botTarget(bot))
    }
    return reply !== null && (reply.found || reply.candidates.length > 0)
  }
  // A bot on another host: its browser's download is there, so that host looks first.
  const file = useGoogleClientFile((text) => saveGoogleSetupKey(bot, text, run), {
    tryHost: () => fromHost(),
    memoryKey: `key-import:${run.id}`,
    guarded: true
  })
  return (
    <div className="mt-2 text-xs text-muted-foreground">
      {watchError && !file.error ? (
        <p role="alert" className="mb-1 text-destructive">
          {watchError.message}
        </p>
      ) : null}
      {t('bots.googleSetup.keyMissed', 'Downloaded the key and Orca didn’t pick it up?')}{' '}
      <Button
        variant="link"
        size="inlineText"
        disabled={busy}
        onClick={() => importWith(file.pick)}
      >
        {t('bots.googleSetup.action.importKey', 'Import a key file')}
      </Button>
      {candidates.length > 0 ? (
        <div className="mt-1 flex flex-col items-start">
          {t('bots.googleSetup.pickHostKey', 'Pick the key file to import:')}
          {candidates.map((candidate) => (
            <Button
              key={candidate.id}
              variant="link"
              size="inlineText"
              className="max-w-full text-left whitespace-normal [overflow-wrap:anywhere]"
              disabled={busy}
              onClick={() => importWith(() => fromHost(candidate))}
            >
              {candidate.name}
            </Button>
          ))}
          <Button
            variant="link"
            size="inlineText"
            disabled={busy}
            onClick={() => importWith(file.pickHere)}
          >
            {t('bots.googleSetup.pickKeyHere', 'Choose a file on this computer')}
          </Button>
        </div>
      ) : null}
      {file.error ? (
        <p role="alert" className="mt-1 text-destructive">
          {file.error}
        </p>
      ) : null}
    </div>
  )
}
