import React from 'react'
import { BotFaceIcon } from '@/components/icons/BotFaceIcon'
import { FilterToggleRow } from '@/components/sidebar/worktree-list/controls/FilterToggleRow'
import { useTranslate } from '@/i18n/use-translate'
import { useBots } from '@/lib/bot-catalog'
import { selectBotsListed } from '@/components/sidebar/sidebar-section-visibility'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'

/** Workspace options › Filters row for a bot's workspaces; only bots on this computer have them. */
export function HideBotCreatedFilterRow(): React.JSX.Element | null {
  const t = useTranslate()
  const hide = useAppStoreKey('hideBotCreatedWorkspaces')
  const setHide = appStoreActions.setHideBotCreatedWorkspaces
  // With the Bots section hidden the filter has nothing to move.
  const botsListed = useAppStoreFields(['settings', 'orcaProfileAuthStatus'], selectBotsListed)
  const hasBots = useBots(botsListed).length > 0
  // Kept while off so the change stays reachable to undo.
  if (!botsListed || (!hasBots && hide)) {
    return null
  }
  return (
    <FilterToggleRow
      icon={<BotFaceIcon className="size-3.5" />}
      label={t('bots.workspaces.hideBotWorkspaces', 'Hide bot workspaces')}
      ariaLabel={t(
        'bots.workspaces.hideBotWorkspacesAria',
        "List a bot's workspaces, made or taken over, only under the bot, not in their project"
      )}
      checked={hide}
      onChange={setHide}
    />
  )
}
