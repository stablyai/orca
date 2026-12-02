// "Ask a member": an admin picks a teammate to run the bot on their agent login (DESIGN 6.5.1).
// It only sends an invitation; the member opts in themself, and the current holder stays until then.
// The team's members come from the shared org roster, drawn like Reassign owner's list.
import React from 'react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { useOrgRoster } from '../billing/team/use-org-roster'
import { MemberAvatar } from '../cloud-workspaces/CloudMemberAvatars'
import type { MemberDirectory } from '../cloud-workspaces/cloud-workspace-format'

export type CloudBotMember = { userId: string; name: string }

export function CloudBotDesignateMenuView({
  members,
  directory,
  provider,
  disabled,
  onPick
}: {
  members: readonly CloudBotMember[]
  /** "Claude" or "Codex": the login they'd be asked for. */
  provider: string
  directory: MemberDirectory
  disabled?: boolean
  onPick: (member: CloudBotMember) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="xs" disabled={disabled || members.length === 0}>
          {t('cloudBots.needs.askMember', 'Ask a member')}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuLabel variant="hint">
          {t(
            'cloudBots.login.askMemberHintAgent',
            'They’re asked to run it on their {{provider}} login',
            {
              provider
            }
          )}
        </DropdownMenuLabel>
        <div className="scrollbar-sleek max-h-72 overflow-y-auto">
          {members.map((member) => (
            <DropdownMenuItem key={member.userId} onSelect={() => onPick(member)}>
              <MemberAvatar userId={member.userId} directory={directory} selfId={null} size="sm" />
              <span className="truncate">{member.name}</span>
            </DropdownMenuItem>
          ))}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** The team's members other than `exclude` (the caller, the current holder, anyone invited). */
export function CloudBotDesignateMenu({
  exclude,
  provider,
  disabled,
  onPick
}: {
  exclude: readonly (string | null | undefined)[]
  provider: string
  disabled?: boolean
  onPick: (member: CloudBotMember) => void
}): React.JSX.Element | null {
  const orgId = useAppStore((state) => state.orcaProfileAuthStatus?.cloud?.activeOrgId ?? null)
  const roster = useOrgRoster(orgId)
  if (roster.result?.status !== 'ok') {
    return null
  }
  const directory: MemberDirectory = new Map()
  const members: CloudBotMember[] = []
  for (const member of roster.result.roster.members) {
    if (!member.userId) {
      continue
    }
    const name = member.displayName || member.email
    directory.set(member.userId, { name, email: member.email })
    if (!exclude.includes(member.userId)) {
      members.push({ userId: member.userId, name })
    }
  }
  return (
    <CloudBotDesignateMenuView
      members={members}
      directory={directory}
      provider={provider}
      disabled={disabled}
      onPick={onPick}
    />
  )
}
