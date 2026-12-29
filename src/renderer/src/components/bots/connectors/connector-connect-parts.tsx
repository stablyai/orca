import React, { useEffect, useState } from 'react'
import { Check, ExternalLink, Loader2, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { BotHowToAsk, HOW_TO_ASK_ESCAPED } from './BotHowToAsk'
import type { BotConnector } from './bot-connectors'
import { BotAppBrandLogo, BotAppBrandMark } from '../apps/BotAppBrandLogo'
import { BotAppLogoBadge } from '../apps/BotAppStepParts'

/** How long a trip waits before its `help` shows: past a normal sign-in, short of the trip's expiry. */
export const CONNECT_HELP_AFTER_MS = 30_000

/** The trip is in the browser: what to finish there, and a way to stop waiting (or `action` instead). */
export function ConnectWaiting({
  label,
  onCancel,
  action,
  help
}: {
  label: string
  /** Shown once the trip has waited CONNECT_HELP_AFTER_MS, for a browser page that never returns. */
  help?: React.ReactNode
} & (
  | { onCancel: () => void; action?: undefined }
  | { onCancel?: undefined; action: React.ReactNode }
)): React.JSX.Element {
  const t = useTranslate()
  const [late, setLate] = useState(false)
  const hasHelp = Boolean(help)
  useEffect(() => {
    if (!hasHelp) {
      return undefined
    }
    const timer = setTimeout(() => setLate(true), CONNECT_HELP_AFTER_MS)
    return () => clearTimeout(timer)
  }, [hasHelp])
  const waiting = (
    <div className="flex items-center gap-3">
      <p
        role="status"
        className="flex min-w-0 flex-1 items-center gap-2 text-sm text-muted-foreground"
      >
        <Loader2 className="size-4 shrink-0 animate-spin" />
        {label}
      </p>
      {action === undefined ? (
        <Button size="sm" variant="ghost" onClick={onCancel}>
          {t('bots.connect.cancel', 'Cancel')}
        </Button>
      ) : (
        action
      )}
    </div>
  )
  return late && help ? (
    <div className="space-y-2">
      {waiting}
      <div className="space-y-4 text-sm text-muted-foreground">{help}</div>
    </div>
  ) : (
    waiting
  )
}

/** A link that opens the browser to add more of a service, e.g. another workspace. */
export type ConnectorMore = { label: string; onClick: () => void }

export function ConnectorMoreLink({ more }: { more: ConnectorMore }): React.JSX.Element {
  return (
    <Button variant="ghost" size="xs" className="-ml-2" onClick={more.onClick}>
      <Plus />
      {more.label}
      <ExternalLink />
    </Button>
  )
}

/**
 * Who the trip signed in as, before anything is turned on; "Not you?" follows the last word and
 * starts over with another account (none when several are linked, as each is the owner). `more`
 * adds without signing out, on the line below.
 */
export function SignedInAs({
  who,
  onNotYou,
  more,
  disabled
}: {
  who: string
  onNotYou: (() => void) | null
  more?: ConnectorMore
  disabled?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const signedIn = (
    <p className="break-words text-sm">
      {t('bots.connect.signedInAs', 'Signed in as {{who}}', { who })}
      {onNotYou ? (
        <>
          {' '}
          <Button variant="link" size="inlineText" disabled={disabled} onClick={onNotYou}>
            {t('bots.connect.notYou', 'Not you?')}
          </Button>
        </>
      ) : null}
    </p>
  )
  return more ? (
    <div className="space-y-1.5">
      {signedIn}
      <ConnectorMoreLink more={more} />
    </div>
  ) : (
    signedIn
  )
}

/** One row per workspace to pick, and a way to add one not listed. */
export function ConnectorWorkspacePicker({
  prompt,
  workspaces,
  another
}: {
  prompt: string
  workspaces: { key: string; icon: React.ReactNode; label: React.ReactNode; onPick: () => void }[]
  another: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">{prompt}</p>
      <div className="-mx-3 flex flex-col gap-0.5">
        {workspaces.map((workspace) => (
          <Button
            key={workspace.key}
            // A lone workspace is the likely pick: Enter takes it.
            autoFocus={workspaces.length === 1}
            variant="ghost"
            className="justify-start"
            onClick={workspace.onPick}
          >
            {workspace.icon}
            {workspace.label}
          </Button>
        ))}
      </div>
      <DialogFooter>{another}</DialogFooter>
    </div>
  )
}

/**
 * A connector setup dialog's header: the service's mark on its tile (checked once the bot is on),
 * the title, and one line: what turning it on does, or who signed in.
 */
/** A setup header's line under "Connect <service>": which bot, and on which host. */
export function connectorSetupFor(bot: { name: string }, hostName: string | null): string {
  return hostName
    ? translate('bots.setup.forOnHost', 'for {{name}} on {{host}}', {
        name: bot.name,
        host: hostName,
        ...HOW_TO_ASK_ESCAPED
      })
    : translate('bots.setup.for', 'for {{name}}', { name: bot.name, ...HOW_TO_ASK_ESCAPED })
}

/** An escaped intro (see HOW_TO_ASK_ESCAPED) as the plain text it reads as: entities decoded, inline
 *  markup dropped, a line break or paragraph edge read as a space. The compact header shows and titles
 *  this same string. */
function plainIntro(intro: string): string {
  // An inert parse: nothing in it runs or loads.
  const body = new DOMParser().parseFromString(intro, 'text/html').body
  for (const lineBreak of body.querySelectorAll('br')) {
    lineBreak.replaceWith(' ')
  }
  for (const paragraph of body.querySelectorAll('p')) {
    paragraph.before(' ')
    paragraph.after(' ')
  }
  // HTML's own whitespace: runs collapse and the ends drop, but a no-break space stays as written.
  return (body.textContent ?? '').replace(/[ \t\n\r\f]+/g, ' ').replace(/^ | $/g, '')
}

export function ConnectorSetupHeader({
  connector,
  title,
  intro,
  line,
  done = false,
  bare = false,
  corner
}: {
  connector: { id: string; Icon: BotConnector['Icon'] }
  title: string
  /** Translated, with the text to type in <code>; see BotHowToAsk. */
  intro: string
  /** In place of `intro`, e.g. who signed in. */
  line?: React.ReactNode
  done?: boolean
  /** The mark alone, with no tile, and a 12px line under the title. */
  bare?: boolean
  /** In place of the dialog's own corner button, centered on the title's line. */
  corner?: React.ReactNode
}): React.JSX.Element {
  const compactIntro = bare && !line && intro ? plainIntro(intro) : null
  const hasSubtitle = Boolean(line || intro)
  return (
    <DialogHeader>
      <div
        className={
          bare ? 'flex items-center gap-1.5 text-left' : 'flex items-center gap-3 text-left'
        }
      >
        <span aria-hidden className="relative shrink-0">
          {bare ? (
            <span className="flex size-8 items-center justify-center">
              <BotAppBrandMark id={connector.id} className="size-6" />
            </span>
          ) : (
            <BotAppBrandLogo app={connector} size="lg" />
          )}
          {done ? <BotAppLogoBadge kind="done" size={bare ? 'sm' : 'md'} /> : null}
        </span>
        <div className={cn('min-w-0 flex-1', hasSubtitle && 'space-y-0.5', !corner && 'pr-6')}>
          <div className="flex min-w-0 items-center gap-2">
            <div className="min-w-0 flex-1">
              <DialogTitle>
                <span className="block truncate" title={title}>
                  {title}
                </span>
              </DialogTitle>
            </div>
            {corner}
          </div>
          {hasSubtitle ? (
            <DialogDescription asChild size={bare ? 'compact' : 'default'}>
              {compactIntro !== null ? (
                // Compact: one line of plain text; a long one ends in … with all of it as the tooltip.
                <div className="min-w-0 truncate" title={compactIntro}>
                  {compactIntro}
                </div>
              ) : (
                <div className={bare ? 'min-w-0' : 'break-words'}>
                  {line ?? (intro ? <BotHowToAsk text={intro} /> : null)}
                </div>
              )}
            </DialogDescription>
          ) : (
            <DialogDescription className="sr-only">{title}</DialogDescription>
          )}
        </div>
      </div>
    </DialogHeader>
  )
}

/** `read()` as it was when the dialog last opened, so the dialog's own change doesn't retitle it mid-flow. */
export function useReadOnOpen<T>(open: boolean, read: () => T): T {
  const [at, setAt] = useState(() => ({ open, value: read() }))
  if (at.open !== open) {
    const next = { open, value: open ? read() : at.value }
    setAt(next)
    return next.value
  }
  return at.value
}

const STEP_CARD_STYLE = {
  done: ['bg-muted/40 px-3 py-2.5', 'bg-status-success text-white'],
  active: ['gap-2.5 bg-card px-3.5 py-3', 'bg-primary text-primary-foreground'],
  upcoming: ['gap-2 bg-muted/40 px-3.5 py-3 opacity-70', 'border border-border bg-card']
} as const

export function StepCard({
  n,
  title,
  state,
  meta,
  children
}: {
  n: 1 | 2
  title: string
  state: keyof typeof STEP_CARD_STYLE
  meta?: React.ReactNode
  children?: React.ReactNode
}): React.JSX.Element {
  const [frame, badge] = STEP_CARD_STYLE[state]
  return (
    <div className={cn('flex flex-col rounded-[10px] border border-border', frame)}>
      <div className="flex items-center gap-2.5">
        <span
          aria-hidden
          className={cn(
            'flex size-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold',
            badge
          )}
        >
          {state === 'done' ? <Check className="size-3 stroke-[2.75]" /> : n}
        </span>
        <span className="min-w-0 flex-1 text-[13px] font-medium">{title}</span>
        {meta ? <span className="shrink-0 text-xs text-muted-foreground">{meta}</span> : null}
      </div>
      {children}
    </div>
  )
}
