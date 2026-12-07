// The Generate description field's agent switcher and status note, with Sign in shortcuts.
import React from 'react'
import { ChevronDown, CircleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { AgentIconLabel } from '@/components/agent/agent-combobox-items'
import { openAntigravitySignInSettings } from '@/components/provider-accounts/open-antigravity-sign-in-settings'
import { getUsageProviderAccountsSectionId } from '@/components/status-bar/usage/usage-provider-settings-target'
import { useTranslate } from '@/i18n/use-translate'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { ownBotHost } from '@/lib/bot-hosts'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store'
import type {
  AvatarGenerationFailure,
  AvatarImageAgent,
  AvatarImageAgentStatus
} from '../../../../shared/avatar-generation/avatar-generation-contract'

export function openAvatarAgentSignInSettings(agent: AvatarImageAgent): void {
  const host = ownBotHost().target
  if (agent === 'antigravity') {
    openAntigravitySignInSettings(host)
    return
  }
  const sectionId = getUsageProviderAccountsSectionId(agent)
  const { openSettingsTarget, openSettingsPage } = useAppStore.getState()
  openSettingsTarget({
    pane: 'accounts',
    repoId: null,
    hostScope: host,
    ...(sectionId ? { sectionId } : {})
  })
  openSettingsPage()
}

function useFailureMessage(): (
  failure: AvatarGenerationFailure,
  agent: string,
  next?: string
) => string {
  const t = useTranslate()
  return (failure, agent, next) => {
    switch (failure) {
      case 'signed-out':
        return next
          ? t(
              'bots.avatar.generate.signedOutSwitched',
              "{{agent}} isn't signed in. Switched to {{next}}.",
              { agent, next }
            )
          : t('bots.avatar.generate.signedOut', "{{agent}} isn't signed in.", { agent })
      case 'usage-limit':
        return t(
          'bots.avatar.generate.usageLimit',
          '{{agent}} hit its usage limit. Try again later.',
          { agent }
        )
      case 'no-image':
        return t(
          'bots.avatar.generate.noImage',
          "{{agent}} didn't make an image. Try rewording your description.",
          { agent }
        )
      case 'timed-out':
        return t('bots.avatar.generate.timedOut', '{{agent}} took too long. Try again.', {
          agent
        })
      case 'unavailable':
        return t('bots.avatar.generate.unavailable', 'No installed agent can make images.')
      case 'failed':
      case 'canceled':
        return t('bots.avatar.generate.failed', "{{agent}} couldn't make an image. Try again.", {
          agent
        })
    }
  }
}

/** Why the last run made no picture, or why Generate switched away from a signed-out agent. */
export type FieldNote = {
  failure: AvatarGenerationFailure
  agent: AvatarImageAgent | null
  next?: AvatarImageAgent | null
}

export function sameNote(a: FieldNote, b: FieldNote | null): boolean {
  return (
    b !== null &&
    a.failure === b.failure &&
    a.agent === b.agent &&
    (a.next ?? null) === (b.next ?? null)
  )
}

export function AvatarGenerateAgentMenu({
  agent,
  agents,
  disabled,
  onSelectAgent,
  onSignIn
}: {
  agent: AvatarImageAgent | null
  agents: readonly AvatarImageAgentStatus[]
  disabled: boolean
  onSelectAgent: (agent: AvatarImageAgent) => void
  onSignIn: (agent: AvatarImageAgent) => void
}): React.JSX.Element {
  const t = useTranslate()
  // One agent needs no choice; the progress line still names it.
  if (!agent || agents.length < 2) {
    return <span />
  }
  const label = getAgentLabel(agent)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost-muted"
          size="xs"
          disabled={disabled}
          aria-label={t('bots.avatar.generate.agent', 'Generate with {{agent}}', {
            agent: label
          })}
          className="min-w-0 shrink gap-1.5 px-1.5 font-normal text-muted-foreground hover:text-foreground data-[state=open]:bg-accent data-[state=open]:text-accent-foreground dark:data-[state=open]:bg-accent/50"
        >
          <span
            aria-hidden
            className="inline-flex size-3.5 shrink-0 items-center justify-center [&_img]:size-3.5 [&_svg]:size-3.5!"
          >
            <AgentIcon agent={agent} size={14} />
          </span>
          <span className="truncate">{label}</span>
          <ChevronDown className="size-3 shrink-0 opacity-70" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-44">
        {agents.map((entry) => {
          const entryLabel = getAgentLabel(entry.agent)
          if (entry.status === 'signed-out') {
            return (
              <div
                key={entry.agent}
                className="flex items-center justify-between gap-2 pl-2.5 text-[13px] leading-4 select-none"
              >
                <span aria-disabled="true" className="flex min-w-0 flex-1 py-[5px] opacity-45">
                  <AgentIconLabel
                    icon={<AgentIcon agent={entry.agent} size={14} />}
                    label={entryLabel}
                  />
                </span>
                <DropdownMenuItem
                  asChild
                  variant="account-row-action"
                  onSelect={() => onSignIn(entry.agent)}
                >
                  <Button
                    type="button"
                    variant="theme-accent-link"
                    size="inlineText"
                    aria-label={t('bots.avatar.generate.signInAgent', 'Sign in to {{agent}}', {
                      agent: entryLabel
                    })}
                    className="shrink-0 cursor-pointer py-[5px] data-[highlighted]:underline"
                  >
                    {t('bots.avatar.generate.signIn', 'Sign in')}
                  </Button>
                </DropdownMenuItem>
              </div>
            )
          }
          return (
            <DropdownMenuItem
              key={entry.agent}
              data-current={entry.agent === agent ? 'true' : undefined}
              aria-current={entry.agent === agent ? 'true' : undefined}
              onSelect={() => onSelectAgent(entry.agent)}
            >
              <AgentIconLabel
                icon={<AgentIcon agent={entry.agent} size={14} />}
                label={entryLabel}
              />
            </DropdownMenuItem>
          )
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function FieldNoteLine({
  note,
  onSignIn
}: {
  note: FieldNote
  onSignIn: (agent: AvatarImageAgent) => void
}): React.JSX.Element {
  const t = useTranslate()
  const failureMessage = useFailureMessage()
  const switched = note.failure === 'signed-out' && Boolean(note.next)
  const signInAgent = note.failure === 'signed-out' ? note.agent : null
  return (
    <p
      role={switched ? 'status' : 'alert'}
      className={cn(
        'mt-1.5 flex items-start gap-1.5 px-0.5 text-xs leading-snug',
        switched ? 'text-muted-foreground' : 'text-destructive'
      )}
    >
      {switched ? null : <CircleAlert className="mt-px size-3.5 shrink-0" />}
      <span>
        {failureMessage(
          note.failure,
          note.agent ? getAgentLabel(note.agent) : '',
          note.next ? getAgentLabel(note.next) : undefined
        )}
        {signInAgent ? (
          <>
            {' '}
            <Button
              type="button"
              variant="link"
              size="inlineText"
              className="underline"
              onClick={() => onSignIn(signInAgent)}
            >
              {t('bots.avatar.generate.signIn', 'Sign in')}
            </Button>
          </>
        ) : null}
      </span>
    </p>
  )
}
