// Upstream's Teammates list (`BotTeamShareList`) for an Orca Cloud bot, so its Sharing draws with
// the same Add field and people rows a computer bot's does. The difference is where people come
// from and what adding means: the Add field offers people on the active Orca team (a cloud bot
// only answers its own team), and adding someone is a grant to ask and see runs, saved through
// PUT …/grants, never an invite or the owner's accounts.
import { useState } from 'react'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import type { GetBotResponse, GrantInput } from '../../../../shared/cloud-bots/cloud-bots-wire'
import type { OrcaOrgMember } from '../../../../shared/orca-profiles/orca-profiles'
import { useOrgRoster } from '../billing/team/use-org-roster'
import {
  teamSharePersonName,
  type TeamSharePerson,
  type TeamShareSuggestion
} from '../bots/team-share/bot-team-share-people'
import type { BotTeamShareList } from '../bots/team-share/use-bot-team-share-list'
import { cloudBotSharing, withoutPerson, withPeople } from './cloud-bot-share-grants'

const MAX_SUGGESTIONS = 8

export type CloudBotTeamShareList = Pick<
  BotTeamShareList,
  | 'owner'
  | 'people'
  | 'query'
  | 'onQueryChange'
  | 'suggestions'
  | 'staged'
  | 'onStage'
  | 'onUnstage'
  | 'onShare'
  | 'sharing'
  | 'onRemove'
  | 'onResend'
  | 'onShareAgain'
>

function memberName(member: OrcaOrgMember): string {
  return member.displayName?.trim() || member.email
}

/** People on the team who could be added for `query`: by name or email, not listed or picked. */
export function teamMemberSuggestions(
  query: string,
  members: readonly OrcaOrgMember[],
  taken: ReadonlySet<string>
): TeamShareSuggestion[] | null {
  const needle = query.trim().toLowerCase()
  if (needle === '') {
    return null
  }
  const found: TeamShareSuggestion[] = []
  for (const member of members) {
    // Provisioned people who never signed in have no user id to grant to yet.
    if (!member.userId || taken.has(member.userId)) {
      continue
    }
    const name = memberName(member)
    if (name.toLowerCase().includes(needle) || member.email.toLowerCase().includes(needle)) {
      found.push({ kind: 'member', key: member.userId, email: member.email, name })
    }
    if (found.length === MAX_SUGGESTIONS) {
      break
    }
  }
  return found
}

export function useCloudBotTeamShareList(
  bot: GetBotResponse,
  /** Replaces the grant set; resolves true once the server took it. */
  putGrants: (grants: GrantInput[]) => Promise<boolean>
): CloudBotTeamShareList {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const orgId = useAppStore((s) => s.orcaProfileAuthStatus?.cloud?.activeOrgId ?? null)
  const roster = useOrgRoster(orgId)
  const members = roster.result?.status === 'ok' ? roster.result.roster.members : []
  const byId = new Map(members.flatMap((m) => (m.userId ? [[m.userId, m] as const] : [])))
  const [query, setQuery] = useState('')
  const [staged, setStaged] = useState<TeamShareSuggestion[]>([])
  const [sharing, setSharing] = useState(false)
  const current = cloudBotSharing(bot.grants)
  const people: TeamSharePerson[] = current.people.map((person) => {
    const member = byId.get(person.userId)
    return {
      kind: 'account',
      key: person.userId,
      name:
        person.name ??
        (member ? memberName(member) : t('cloudBots.sharing.aMember', 'A team member')),
      email: member?.email ?? ''
    }
  })
  const taken = new Set([...people.map((p) => p.key), ...staged.map((s) => s.key)])
  const save = async (next: (inputs: GrantInput[]) => GrantInput[]): Promise<boolean> => {
    // Read-only sets never reach here (the group hides the controls), but stay safe if they do.
    if (!current.inputs) {
      return false
    }
    setSharing(true)
    const saved = await putGrants(next(current.inputs))
    setSharing(false)
    return saved
  }
  return {
    // A cloud bot belongs to the team, not to one person: owners and admins are their own row.
    owner: null,
    people,
    query,
    onQueryChange: setQuery,
    suggestions: teamMemberSuggestions(query, members, taken),
    staged,
    onStage: (suggestion) => {
      setQuery('')
      setStaged((list) => [...list, suggestion])
    },
    onUnstage: (suggestion) =>
      setStaged((list) => list.filter((entry) => entry.key !== suggestion.key)),
    sharing,
    onShare: async () => {
      const sent = staged
      if (sent.length === 0) {
        return false
      }
      const saved = await save((inputs) =>
        withPeople(
          inputs,
          sent.map((entry) => entry.key)
        )
      )
      if (saved) {
        setStaged((list) => list.filter((entry) => !sent.includes(entry)))
      }
      return saved
    },
    onRemove: (person) =>
      void confirm({
        title: t('cloudBots.sharing.removeTitle', 'Remove {{name}}?', {
          name: teamSharePersonName(person)
        }),
        description: current.team
          ? t(
              'cloudBots.sharing.removeTeamOn',
              'Everyone on the team can still ask {{bot}}, so they keep that until you turn it off.',
              { bot: bot.bot.name }
            )
          : t(
              'cloudBots.sharing.removeTeamOff',
              'They can no longer ask {{bot}} or see its runs.',
              { bot: bot.bot.name }
            ),
        confirmLabel: t('cloudBots.sharing.remove', 'Remove'),
        confirmVariant: 'destructive'
      }).then((yes) => (yes ? save((inputs) => withoutPerson(inputs, person.key)) : false)),
    // Grants take effect at once: there is no invite to resend or answer to wait for.
    onResend: () => undefined,
    onShareAgain: async () => false
  }
}
