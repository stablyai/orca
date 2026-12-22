// The Generate description field's agent switcher and error note, with Sign in shortcuts.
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
import { appStoreActions } from '@/store/actions'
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
  appStoreActions.openSettingsTarget({
    pane: 'accounts',
    repoId: null,
    hostScope: host,
    intent: 'native-accounts',
    ...(sectionId ? { sectionId } : {})
  })
  appStoreActions.openSettingsPage()
}

function useFailureMessage(): (failure: AvatarGenerationFailure, agent: string) => string {
  const t = useTranslate()
  return (failure, agent) => {
    switch (failure) {
      case 'signed-out':
        return t(
          'bots.avatar.generate.signedOut',
          "{{agent}} isn't signed in. Sign in to it, then try again.",
          { agent }
        )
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

/** Why the last run made no picture, for the line under the field. */
export type FieldNote = { failure: AvatarGenerationFailure; agent: AvatarImageAgent | null }

export function sameNote(a: FieldNote, b: FieldNote | null): boolean {
  return b !== null && a.failure === b.failure && a.agent === b.agent
}

function SignedOutAgentRow({
  agent,
  label,
  onSignIn
}: {
  agent: AvatarImageAgent
  label: string
  onSignIn: (agent: AvatarImageAgent) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex items-center justify-between gap-2 py-0.5 pr-1 pl-2.5 text-[13px] leading-4 select-none">
      <span aria-disabled="true" className="flex min-w-0 flex-1 py-1 opacity-45">
        <AgentIconLabel icon={<AgentIcon agent={agent} size={14} />} label={label} />
      </span>
      <DropdownMenuItem asChild variant="account-row-action" onSelect={() => onSignIn(agent)}>
        <Button
          type="button"
          variant="outline"
          size="xs"
          aria-label={t('bots.avatar.generate.signInAgent', 'Sign in to {{agent}}', {
            agent: label
          })}
          className="cursor-pointer"
        >
          {t('bots.avatar.generate.signIn', 'Sign in')}
        </Button>
      </DropdownMenuItem>
    </div>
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
  if (agents.length === 0) {
    return <span />
  }
  // One ready agent needs no choice; one signed-out agent gets a direct regular Sign in button.
  if (agents.length < 2) {
    if (agent) {
      return (
        <span className="inline-flex min-w-0 items-center gap-1.5 px-1.5 text-xs text-muted-foreground">
          <AgentIcon agent={agent} size={14} />
          <span className="truncate">{getAgentLabel(agent)}</span>
        </span>
      )
    }
    const onlyAgent = agents[0].agent
    const onlyLabel = getAgentLabel(onlyAgent)
    return (
      <Button
        type="button"
        variant="outline"
        size="xs"
        disabled={disabled}
        aria-label={t('bots.avatar.generate.signInAgent', 'Sign in to {{agent}}', {
          agent: onlyLabel
        })}
        onClick={() => onSignIn(onlyAgent)}
      >
        {t('bots.avatar.generate.signIn', 'Sign in')}
      </Button>
    )
  }
  if (!agent) {
    return (
      <div className="flex flex-wrap justify-center gap-1.5">
        {agents.map(({ agent: target }) => {
          const label = getAgentLabel(target)
          return (
            <Button
              key={target}
              type="button"
              variant="outline"
              size="xs"
              disabled={disabled}
              aria-label={t('bots.avatar.generate.signInAgent', 'Sign in to {{agent}}', {
                agent: label
              })}
              onClick={() => onSignIn(target)}
            >
              <AgentIcon agent={target} size={14} />
              {label}
            </Button>
          )
        })}
      </div>
    )
  }
  const label = getAgentLabel(agent)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost-muted-disclosure"
          size="xs"
          disabled={disabled}
          aria-label={t('bots.avatar.generate.agent', 'Generate with {{agent}}', {
            agent: label
          })}
          className="min-w-0 shrink"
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
              <SignedOutAgentRow
                key={entry.agent}
                agent={entry.agent}
                label={entryLabel}
                onSignIn={onSignIn}
              />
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

export function FieldNoteLine({ note }: { note: FieldNote }): React.JSX.Element {
  const failureMessage = useFailureMessage()
  return (
    <p
      role="alert"
      className="mt-1.5 flex items-start gap-1.5 text-xs leading-snug text-destructive"
    >
      <CircleAlert className="mt-px size-3.5 shrink-0" />
      {failureMessage(note.failure, note.agent ? getAgentLabel(note.agent) : '')}
    </p>
  )
}
