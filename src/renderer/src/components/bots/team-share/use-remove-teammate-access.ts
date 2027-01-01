// Removing a teammate's access: one copy, one skip setting and one removal for every entry point. The
// Settings list asks in the app's confirm; the Share dialog draws the same confirm in place.
import { useCallback, useMemo } from 'react'
import { toast } from 'sonner'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { persistConfirmationSkipPreference } from '@/lib/confirmation/confirmation-skip-preference'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../../shared/bot-types'
import { errorMessage } from '../../../../../shared/errors/error-message'
import type { TeamRole } from '#shared/bots/sharing/bot-share-role'
import { teamSharePersonName, type TeamSharePerson } from './bot-team-share-people'
import { removeBotTeamShare } from './bot-team-share-rpc'

export type RemovableTeammate = {
  shareId: string
  name: string
  /** They have the agent's page alone: no workspace, terminals or automations to lose. */
  viewOnly?: true
}

export const removableTeammate = (person: TeamSharePerson): RemovableTeammate => ({
  shareId: person.key,
  name: teamSharePersonName(person),
  ...(person.viewOnly ? { viewOnly: true } : {})
})

type RemoveAccessCopy = { title: string; description: string; confirmLabel: string }

export type TeammateAccessRemoval = {
  copy: (person: RemovableTeammate) => RemoveAccessCopy
  /** Whether Remove access asks first; off once Don't ask again was ticked. */
  asks: () => boolean
  /** Removes now; resolves true once the host removed them. `dontAskAgain` saves the skip. */
  remove: (person: RemovableTeammate, dontAskAgain?: boolean) => Promise<boolean>
  /** Asks in the app's confirm unless skipped, then removes; false if kept or it failed. */
  confirmAndRemove: (person: RemovableTeammate) => Promise<boolean>
}

export function useRemoveTeammateAccess(
  bot: Pick<Bot, 'id' | 'hostId' | 'name'>,
  /** By share, whom the team that has the agent has too: it offers it to them again. */
  teamRoles?: Readonly<Record<string, TeamRole>>
): TeammateAccessRemoval {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const copy = useCallback(
    (person: RemovableTeammate): RemoveAccessCopy => {
      const firstName = person.name.trim().split(/\s+/)[0] || person.name
      return {
        title: t('bots.teamShare.removeAccess.title', 'Remove {{name}}’s access?', {
          name: person.name
        }),
        description: [
          person.viewOnly
            ? t(
                'bots.teamShare.removeAccess.viewOnlyBody',
                '{{firstName}} can no longer open the page about {{agent}}, and their devices are disconnected from it.',
                { firstName, agent: bot.name }
              )
            : t(
                'bots.teamShare.removeAccess.body',
                '{{firstName}} loses access to {{agent}} and their devices are disconnected from it. Their workspace on your computer closes, including its terminals, and automations made for them are paused. Their chats stay.',
                { firstName, agent: bot.name }
              ),
          teamRoles?.[person.shareId]
            ? t(
                'bots.teamShare.removeAccess.stillTeam',
                '{{firstName}} can get {{agent}} again through the team.',
                { firstName, agent: bot.name }
              )
            : ''
        ]
          .join(' ')
          .trim(),
        confirmLabel: t('bots.teamShare.removeAccess.confirm', 'Remove access')
      }
    },
    [bot.name, t, teamRoles]
  )
  const remove = useCallback(
    (person: RemovableTeammate, dontAskAgain = false): Promise<boolean> => {
      if (dontAskAgain) {
        persistConfirmationSkipPreference('skipRemoveAccessConfirm')
      }
      return removeBotTeamShare(bot, person.shareId).then(
        () => true,
        (error: unknown) => {
          toast.error(errorMessage(error))
          return false
        }
      )
    },
    [bot]
  )
  return useMemo(() => {
    const asks = (): boolean => !useAppStore.getState().settings?.skipRemoveAccessConfirm
    return {
      copy,
      asks,
      remove,
      confirmAndRemove: async (person) => {
        let dontAskAgain = false
        const confirmed =
          !asks() ||
          (await confirm({
            ...copy(person),
            confirmVariant: 'destructive',
            dontAskAgain: {
              onConfirmed: () => {
                dontAskAgain = true
              }
            }
          }))
        return confirmed ? remove(person, dontAskAgain) : false
      }
    }
  }, [confirm, copy, remove])
}
