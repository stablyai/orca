// The words a Needs-you item shows. The server's title, except where the client can say more than the
// server can: a takeover someone else handed back (G-43) names who did, from the team roster, since the
// server never puts a name or an id in a title. An unknown person stays "A teammate".
import type { Translate } from '@/i18n/use-translate'
import type { OrcaOrgMember } from '../../../../shared/orca-profiles/orca-profiles'
import type { NeedsYouItem } from '../../../../shared/cloud-bots/cloud-bots-conversation-wire'

/** Team member names by user id: display name, else email. */
export function memberNamesById(members: readonly OrcaOrgMember[]): Map<string, string> {
  const names = new Map<string, string>()
  for (const member of members) {
    const name = member.displayName?.trim() || member.email
    if (member.userId && name) {
      names.set(member.userId, name)
    }
  }
  return names
}

export function needsYouTitle(
  item: NeedsYouItem,
  names: ReadonlyMap<string, string>,
  t: Translate
): string {
  // Only the G-43 shape (the server sends both fields together); every other item keeps its own title.
  if (
    item.kind !== 'takeover_ended' ||
    item.byUserId === undefined ||
    item.keptWork === undefined
  ) {
    return item.title
  }
  const name =
    (item.byUserId ? names.get(item.byUserId) : undefined) ??
    t('cloudBots.needs.aTeammate', 'A teammate')
  const task = item.taskKey ?? t('cloudBots.needs.yourTask', 'your task')
  return item.keptWork
    ? t(
        'cloudBots.needs.handedBackKept',
        '{{name}} handed {{task}} back to the bot, ending your takeover. Anything you hadn’t pushed stays on your old worktree, which the bot never reuses.',
        { name, task }
      )
    : t(
        'cloudBots.needs.handedBackEmpty',
        '{{name}} handed {{task}} back to the bot before you opened it. Nothing of yours was on the worktree.',
        { name, task }
      )
}
