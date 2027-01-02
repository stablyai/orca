// The live step list, and the card for a step the person does. Neither posts a chat message: Done,
// "Take over from here" and "Let me do this one" are card answers the bot reads.
import React from 'react'
import { Check, ExternalLink, LoaderCircle } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { AgentWorkingSpinner } from '@/components/agent/status/AgentWorkingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import { botTarget, type BotRef } from '@/lib/bot-hosts'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import {
  googleSetupAwaitsKey,
  type GoogleSetupRun,
  type GoogleSetupStep
} from '#shared/google/google-setup-run'
import {
  googleSetupProgressView,
  googleSetupShownStepStatus,
  googleSetupStepCardImportsKey,
  googleSetupStepCardView
} from '#shared/google/google-setup-card-view'
import { GoogleBrandingLinks } from '../GoogleBrandingLinks'
import { googleConsoleStepUrl } from '#shared/google/google-console-setup'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import type { GoogleSetupFoundKey } from '#shared/google/google-setup-ipc-types'
import { errorMessage } from '#shared/errors/error-message'
import { type GoogleHostView, openInMyBrowser, refreshGoogle } from '../google-connect-client'
import { googleStepNotes } from '../google-copy'
import { GoogleSetupBlockerPanel } from './GoogleSetupBlockerPanel'
import { GoogleSetupKeyImport, saveGoogleSetupKey } from './GoogleSetupKeyImport'
import { useCaptureClientKey, type KeySource } from '../use-capture-google-key'
import {
  GoogleSetupCardFrame,
  GoogleSetupReceipt,
  GoogleSetupStepNotes
} from './GoogleSetupCardParts'
import { googleSetupStepTitle } from './google-setup-card-copy'
import { answerGoogleSetup, stopGoogleSetup, useGoogleSetupBlocker } from './google-setup-run-store'
import { useNativeChatViewGuard } from '../../../native-chat/pane/ownership/native-chat-view-memory'

function keySource(run: GoogleSetupRun, armed: boolean, remoteHost: boolean): KeySource {
  // Local Orca browsers and paired client-hosted pages claim the key in main as it downloads;
  // guide-browser and remote-host setups watch this desktop's Downloads folder as a fallback.
  if (!armed || !googleSetupAwaitsKey(run)) {
    return null
  }
  if (run.mode === 'guide-browser') {
    return {
      kind: 'downloads',
      runId: run.id,
      mode: run.mode,
      ...(run.projectId ? { projectId: run.projectId } : {})
    }
  }
  if (remoteHost && run.mode !== 'unchosen' && run.projectId) {
    return {
      kind: 'downloads',
      runId: run.id,
      mode: run.mode,
      projectId: run.projectId,
      requireProjectMatch: true
    }
  }
  return null
}

const DONE_KEY_READ_TIMEOUT_MS = 3000

/** Whether a key found in Downloads replaces the host's saved one: only a newer file does (Make a
 *  new key), so a key saved elsewhere, or one Google no longer knows, isn't re-imported. A host
 *  that didn't answer may hold a newer key, so nothing is imported over it: Done answers as before,
 *  and a missing key shows Import a key file. */
function importsFoundKey(found: GoogleSetupFoundKey, host: GoogleHostView | null): boolean {
  if (host?.status !== 'ready') {
    return false
  }
  const { client } = host.google
  return !client || found.modifiedAt > client.savedAt
}

/** A step card answer. Done on the key step in the person's own browser saves a key already in
 *  Downloads first: the watch only sees files that land while its card is on screen. */
async function answerStepCard(bot: BotRef, run: GoogleSetupRun, values: string[]): Promise<void> {
  if (
    values[0] === 'done' &&
    values[1] === 'client' &&
    keySource(run, true, bot.hostId !== LOCAL_EXECUTION_HOST_ID)
  ) {
    // Each read has its own limit. A stalled Downloads mount or an unanswered host answers Done as
    // before, without importing.
    const [found, host] = await Promise.all([
      withTimeout(
        window.api.googleSetup.findDownloadedKey({
          since: run.startedAt,
          ...(run.projectId ? { projectId: run.projectId } : {})
        }),
        DONE_KEY_READ_TIMEOUT_MS,
        null
      ),
      withTimeout(refreshGoogle(botTarget(bot)), DONE_KEY_READ_TIMEOUT_MS, null)
    ])
    if (found && importsFoundKey(found, host)) {
      return saveGoogleSetupKey(bot, found.text, run)
    }
  }
  await answerGoogleSetup(bot, 'step', values, run)
}

/** Saves the app key the moment it lands in Downloads, from the person's own browser. */
function useSetupKeyCapture(
  bot: BotRef,
  run: GoogleSetupRun,
  owns: boolean
): { owns: boolean; error: string | null } {
  const error = useCaptureClientKey(
    keySource(run, owns, bot.hostId !== LOCAL_EXECUTION_HOST_ID),
    (text) => saveGoogleSetupKey(bot, text, run)
  )
  return { owns, error }
}

function answerAccount(bot: BotRef, run: GoogleSetupRun, values: string[]): void {
  void answerGoogleSetup(bot, 'account', values, run).catch((error: unknown) =>
    toast.error(errorMessage(error))
  )
}

function answerStep(bot: BotRef, run: GoogleSetupRun, values: string[]): void {
  void answerGoogleSetup(bot, 'step', values, run).catch((error: unknown) =>
    toast.error(errorMessage(error))
  )
}

function StepMark({ index, status }: { index: number; status: string }): React.JSX.Element {
  return (
    <span
      data-status={status}
      className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border border-border text-2xs font-semibold text-muted-foreground tabular-nums data-[status=active]:border-foreground data-[status=done]:border-transparent data-[status=done]:bg-foreground data-[status=done]:text-background data-[status=needs-user]:border-chat-warning data-[status=needs-user]:text-chat-warning"
    >
      {status === 'done' ? <Check className="size-3" /> : index + 1}
    </span>
  )
}

export function GoogleSetupProgressCard({
  bot,
  botName,
  run,
  newest
}: {
  bot: BotRef
  botName: string
  run: GoogleSetupRun
  /** Only the newest copy in the chat acts: it waits for the key and shows the buttons. */
  newest: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const capture = useSetupKeyCapture(bot, run, newest)
  // Kept with the chat tab: a card released mid-stop returns still stopping.
  const [stopping, setStopping] = useNativeChatViewGuard(`google-setup-stop:${run.id}`, false)
  const stop = (): void => {
    setStopping(true)
    void stopGoogleSetup(bot, run.id)
      .catch((error: unknown) => toast.error(errorMessage(error)))
      .finally(() => setStopping(false))
  }
  const blocker = useGoogleSetupBlocker(bot)
  const view = googleSetupProgressView(run, blocker, capture.owns)
  const { panel, letMe } = view
  const services = run.services ?? []
  const state =
    view.state === 'done'
      ? t('bots.googleSetup.progress.done', 'Done')
      : view.state === 'waiting'
        ? t('bots.googleSetup.progress.waiting', 'Waiting for you')
        : view.state === 'working'
          ? t('bots.googleSetup.progress.working', 'Working')
          : view.state === 'stopped'
            ? t('bots.googleSetup.progress.stopped', 'Stopped')
            : null
  return (
    <div>
      <GoogleSetupCardFrame
        heading={t('bots.googleSetup.progress.heading', 'Setting up Google')}
        trailing={
          state ? (
            <span className="inline-flex items-center gap-1">
              {view.state === 'working' ? (
                <AgentWorkingSpinner
                  size={12}
                  classic={<LoaderCircle className="size-3 animate-spin" aria-hidden />}
                />
              ) : null}
              {state}
            </span>
          ) : null
        }
      >
        <ol className="mt-1 space-y-1.5">
          {view.steps.map((step, index) => {
            const entry = run.steps[step]
            const status = googleSetupShownStepStatus(run, step)
            const who =
              status === 'done'
                ? entry?.by === 'user'
                  ? t('bots.googleSetup.progress.you', 'You')
                  : botName
                : null
            // A stopped run's open step drops what it asked of the person.
            const note = status === (entry?.status ?? 'pending') ? (entry?.note ?? who) : null
            return (
              <li key={step} data-status={status} className="flex gap-2.5">
                <StepMark index={index} status={status} />
                <div className="min-w-0">
                  <div
                    data-status={status}
                    className="text-sm text-foreground data-[status=pending]:text-muted-foreground"
                  >
                    {googleSetupStepTitle(step, services)}
                  </div>
                  {note ? (
                    <div
                      data-status={status}
                      className="text-xs text-muted-foreground data-[status=needs-user]:text-chat-warning"
                    >
                      {note}
                    </div>
                  ) : null}
                  {step === 'account' && view.switchAccount ? (
                    <Button
                      variant="link"
                      size="inlineText"
                      onClick={() => answerAccount(bot, run, ['other'])}
                    >
                      {t('bots.googleSetup.otherAccount', 'Switch account')}
                    </Button>
                  ) : null}
                </div>
              </li>
            )
          })}
        </ol>
        {capture.error && !view.keyImport && !googleSetupStepCardImportsKey(run) ? (
          <p role="alert" className="mt-2 text-xs text-destructive">
            {capture.error}
          </p>
        ) : null}
        {view.keyImport ? <GoogleSetupKeyImport bot={bot} run={run} /> : null}
        {panel ? <GoogleSetupBlockerPanel bot={bot} run={run} blocker={panel} /> : null}
        {letMe ? (
          <div className="mt-2">
            <Button
              variant="link"
              size="inlineText"
              onClick={() => answerStep(bot, run, ['let-me', letMe])}
            >
              {t('bots.googleSetup.letMe', 'Let me do this one')}
            </Button>
          </div>
        ) : null}
        {view.stop ? (
          <div className="mt-2.5">
            <Button variant="link-muted" size="inlineText" disabled={stopping} onClick={stop}>
              {t('bots.googleSetup.stop', 'Stop setup')}
            </Button>
          </div>
        ) : null}
      </GoogleSetupCardFrame>
      {view.state === 'stopped' && newest ? (
        <GoogleSetupReceipt text={t('bots.googleSetup.receipt.stopped', 'Setup stopped')} />
      ) : null}
    </div>
  )
}

/** The console page for a step, for "Open in my browser"; null for steps that have none. */
function stepUrl(run: GoogleSetupRun, step: GoogleSetupStep): string | null {
  if (step === 'account' || step === 'connect') {
    return null
  }
  return googleConsoleStepUrl(step, {
    choices: run.services ?? [],
    ...(run.projectId ? { projectId: run.projectId } : {})
  })
}

export function GoogleSetupStepCard({
  bot,
  botName,
  step,
  run,
  newest
}: {
  bot: BotRef
  botName: string
  step: GoogleSetupStep
  run: GoogleSetupRun
  /** Orca writes a waiting step card again at the bottom; only the newest copy acts. */
  newest: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const view = googleSetupStepCardView(run, step, newest)
  const { n, total, done, handedBack, acts, ended, takeOver, watching } = view
  // Kept with the chat tab: a step card released mid-answer returns still sending it. Only the card that acts listens.
  const [busy, setBusy, isBusy] = useNativeChatViewGuard(
    acts ? `google-setup-step:${run.id}:${step}` : undefined,
    false
  )
  const locked = !acts || busy
  const url = run.mode === 'guide-browser' ? stepUrl(run, step) : null
  const lead = run.steps[step]?.note
  const notes = step === 'account' || step === 'connect' ? [] : googleStepNotes(step, run.kind)
  const send = (values: string[]): void => {
    if (isBusy()) {
      return
    }
    setBusy(true)
    void answerStepCard(bot, run, values)
      .catch((error: unknown) => toast.error(errorMessage(error)))
      .finally(() => setBusy(false))
  }
  return (
    <div>
      <GoogleSetupCardFrame
        heading={t('bots.googleSetup.step.headingCount', 'Your turn · {{n}} of {{total}}', {
          n,
          total
        })}
        trailing={
          watching && !busy ? (
            <span className="inline-flex items-center gap-1">
              <LoaderCircle className="size-3 animate-spin" aria-hidden />
              {t('bots.googleSetup.step.watching', 'Watching the page')}
            </span>
          ) : null
        }
      >
        <div className="mt-0.5 text-sm font-medium text-foreground">
          {googleSetupStepTitle(step, run.services ?? [])}
        </div>
        {lead ? <p className="mt-0.5 text-xs text-muted-foreground">{lead}</p> : null}
        {!newest && !done && !ended ? (
          <p className="mt-0.5 text-xs text-muted-foreground">
            {t('bots.googleSetup.movedDown', 'Continued further down.')}
          </p>
        ) : null}
        {notes.length > 0 ? <GoogleSetupStepNotes notes={notes} /> : null}
        {view.keyImport ? <GoogleSetupKeyImport bot={bot} run={run} /> : null}
        {ended ? null : (
          <>
            {!done && !handedBack && step === 'links' ? (
              <div className="mt-2">
                <GoogleBrandingLinks />
              </div>
            ) : null}
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {url ? (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={locked}
                  onClick={() => openInMyBrowser(url)}
                >
                  {t('bots.googleSetup.step.openInBrowser', 'Open in browser')}
                  <ExternalLink />
                </Button>
              ) : null}
              <Button
                size="xs"
                variant="outline"
                disabled={locked}
                onClick={() => send(['done', step])}
              >
                {t('bots.googleSetup.step.done', 'Done')}
              </Button>
            </div>
            {takeOver ? (
              <div className="mt-1.5">
                <Button
                  variant="link"
                  size="inlineText"
                  disabled={locked}
                  onClick={() => send(['take-over', step])}
                >
                  {t('bots.googleSetup.takeOver', 'Take over from here')}
                </Button>
              </div>
            ) : null}
          </>
        )}
      </GoogleSetupCardFrame>
      {done ? (
        <GoogleSetupReceipt text={t('bots.googleSetup.receipt.done', '✓ Done')} />
      ) : handedBack ? (
        <GoogleSetupReceipt
          text={t('bots.googleSetup.receipt.takeOver', '✓ {{bot}} takes over from here', {
            bot: botName
          })}
        />
      ) : null}
    </div>
  )
}
