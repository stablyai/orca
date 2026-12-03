// The line under the Generate description field: why the last run made no picture, or that no
// agent here can make one yet.
import React, { useEffect, useRef, useState } from 'react'
import { Trans } from 'react-i18next'
import { CircleAlert } from 'lucide-react'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { i18n } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { getAgentCatalog, getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { openAppHttpLinkFromAnchor } from '@/lib/browser/navigation/app-http-link-open'
import { cn } from '@/lib/class-names'
import {
  AVATAR_IMAGE_AGENTS,
  type AvatarGenerationFailure,
  type AvatarImageAgent
} from '../../../../shared/avatar-generation/avatar-generation-contract'
import { LineAction } from './BotPictureIntakeLine'

function useFailureMessage(): (failure: AvatarGenerationFailure, agent: string) => string {
  const t = useTranslate()
  // One short line each, so it fits under the field at the popover's narrowest.
  return (failure, agent) => {
    switch (failure) {
      case 'signed-out':
        return t('bots.avatar.generate.line.signedOut', "{{agent}} isn't signed in.", { agent })
      case 'usage-limit':
        return t('bots.avatar.generate.line.usageLimit', '{{agent}} hit its usage limit.', {
          agent
        })
      case 'no-image':
        return t('bots.avatar.generate.line.noImage', '{{agent}} made no image.', { agent })
      case 'timed-out':
        return t('bots.avatar.generate.line.timedOut', '{{agent}} took too long.', { agent })
      case 'unavailable':
        return t('bots.avatar.generate.line.unavailable', 'No agent here makes images.')
      case 'failed':
      case 'canceled':
        return t('bots.avatar.generate.line.failed', "Couldn't make an image.")
    }
  }
}

/** A line under the field: one line, starting at the field's text (its 1px border and 10px inset). */
const LINE =
  'mt-1.5 flex min-h-5 items-center gap-1.5 overflow-hidden rounded-sm pl-[11px] text-xs leading-4 whitespace-nowrap transition-colors'

/** Why the last run made no picture, for the line under the field. */
export type FieldNote = { failure: AvatarGenerationFailure; agent: AvatarImageAgent | null }

export function sameNote(a: FieldNote, b: FieldNote | null): boolean {
  return b !== null && a.failure === b.failure && a.agent === b.agent
}

/** Generate was pressed with no signed-in agent: `nudge` counts the presses. Each one moves focus to
 *  Check again (which reads out the line it sits in) and briefly brings the line forward. */
function useNudge(nudge: number): {
  emphasized: boolean
  actionRef: React.RefObject<HTMLButtonElement | null>
} {
  const actionRef = useRef<HTMLButtonElement>(null)
  const [emphasized, setEmphasized] = useState(false)
  // Only presses made while this line shows: one that mounts later doesn't take focus.
  const seen = useRef(nudge)
  useEffect(() => {
    if (nudge === seen.current) {
      return
    }
    seen.current = nudge
    actionRef.current?.focus({ preventScroll: true })
    setEmphasized(true)
    const timer = setTimeout(() => setEmphasized(false), 1200)
    return () => clearTimeout(timer)
  }, [nudge])
  return { emphasized, actionRef }
}

/** Check again, or while a check is out its progress: the same button either way, so focus (and the
 *  nudge's target) stays put. Still focusable while checking; a press then does nothing. */
function CheckAgain({
  actionRef,
  describedBy,
  checking,
  checkingLabel,
  onRecheck
}: {
  actionRef: React.RefObject<HTMLButtonElement | null>
  describedBy: string
  checking: boolean
  checkingLabel?: string
  onRecheck: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <LineAction
      ref={actionRef}
      aria-describedby={checking ? undefined : describedBy}
      aria-disabled={checking || undefined}
      onClick={checking ? undefined : onRecheck}
      className={cn(
        'shrink-0',
        checking && 'inline-flex cursor-default items-center gap-1.5 no-underline'
      )}
    >
      {checking ? (
        <>
          <LoadingSpinner className="size-3 shrink-0" />
          {checkingLabel ?? t('bots.avatar.generate.rechecking', 'Checking…')}
        </>
      ) : (
        t('bots.avatar.generate.checkAgain', 'Check again')
      )}
    </LineAction>
  )
}

export function FieldNoteLine({
  note,
  nudge = 0,
  checking = false,
  onRecheck,
  onRetry
}: {
  note: FieldNote
  nudge?: number
  /** A check is out, so Check again shows its progress. */
  checking?: boolean
  /** Offered on a sign-in note: signing in elsewhere shows here only once checked again. */
  onRecheck?: () => void
  /** Offered on any other failure but a missing agent. */
  onRetry?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const failureMessage = useFailureMessage()
  const { emphasized, actionRef } = useNudge(nudge)
  const id = React.useId()
  const recheck = note.failure === 'signed-out' ? onRecheck : undefined
  const retry =
    note.failure === 'signed-out' || note.failure === 'unavailable' ? undefined : onRetry
  return (
    <p className={cn(LINE, 'text-destructive', emphasized && 'bg-destructive/10')}>
      <CircleAlert className="size-3.5 shrink-0" />
      {/* The message alone is announced, so Check again turning into progress isn't read out again. A
          sign-in note is routine status; a failed run is an alert. */}
      <span id={id} role={note.failure === 'signed-out' ? 'status' : 'alert'} className="truncate">
        {failureMessage(note.failure, note.agent ? getAgentLabel(note.agent) : '')}
      </span>
      {recheck ? (
        <CheckAgain
          actionRef={actionRef}
          describedBy={id}
          checking={checking}
          onRecheck={recheck}
        />
      ) : retry ? (
        <LineAction aria-describedby={id} onClick={retry} className="shrink-0">
          {t('bots.avatar.generate.retry', 'Retry')}
        </LineAction>
      ) : null}
    </p>
  )
}

/** No agent to run: the first check (or Check again) is still out, or none was found here. */
export type GeneratorState = 'checking' | 'none'

function AgentDocsLink({
  href,
  children
}: {
  href?: string
  children?: React.ReactNode
}): React.JSX.Element {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={openAppHttpLinkFromAnchor}
      className="rounded-sm underline decoration-current/40 underline-offset-2 outline-none hover:decoration-current focus-visible:ring-[3px] focus-visible:ring-ring/50"
    >
      {children}
    </a>
  )
}

/** Says plainly that Generate needs an image agent here: each name opens its install and sign-in
 *  page, and Check again picks one up once set up. */
export function GeneratorLine({
  state,
  nudge = 0,
  onRecheck
}: {
  state: GeneratorState
  nudge?: number
  onRecheck: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { emphasized, actionRef } = useNudge(nudge)
  const id = React.useId()
  const catalog = getAgentCatalog()
  const [first, second] = AVATAR_IMAGE_AGENTS.map((agent) => ({
    label: getAgentLabel(agent),
    href: catalog.find((entry) => entry.id === agent)?.homepageUrl
  }))
  const checking = state === 'checking'
  // The same children either way, so Check again's button stays mounted (and focused) as it turns
  // into the check's progress and back.
  return (
    <p className={cn(LINE, emphasized ? 'bg-muted text-foreground' : 'text-muted-foreground')}>
      {checking ? null : (
        <span id={id} className="min-w-0 truncate">
          <Trans
            i18n={i18n}
            defaults={t(
              'bots.avatar.generate.line.needs',
              'Needs <first>{{first}}</first> or <second>{{second}}</second>.',
              { first: first?.label, second: second?.label }
            )}
            components={{
              first: <AgentDocsLink href={first?.href} />,
              second: <AgentDocsLink href={second?.href} />
            }}
          />
        </span>
      )}
      <CheckAgain
        actionRef={actionRef}
        describedBy={id}
        checking={checking}
        checkingLabel={t('bots.avatar.generate.checking', 'Looking for {{first}} or {{second}}…', {
          first: first?.label,
          second: second?.label
        })}
        onRecheck={onRecheck}
      />
    </p>
  )
}

/** Tells assistive tech that a check of the image agents started, and how it settled. */
export function AgentCheckStatus({
  checking,
  agent,
  ready
}: {
  checking: boolean
  agent: AvatarImageAgent | null
  ready: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const failureMessage = useFailureMessage()
  // Only a check seen settling here is announced, not the answer already in at mount.
  const [wasChecking, setWasChecking] = useState(checking)
  const [settled, setSettled] = useState(false)
  if (checking !== wasChecking) {
    setWasChecking(checking)
    setSettled(!checking)
  }
  const label = agent ? getAgentLabel(agent) : ''
  const message = checking
    ? t('bots.avatar.generate.rechecking', 'Checking…')
    : !settled
      ? ''
      : ready
        ? t('bots.avatar.generate.ready', '{{agent}} is ready.', { agent: label })
        : agent
          ? failureMessage('signed-out', label)
          : failureMessage('unavailable', '')
  return (
    <span role="status" className="sr-only">
      {message}
    </span>
  )
}
