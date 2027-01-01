import React from 'react'
import { BotFaceIcon } from '@/components/icons/BotFaceIcon'
import { FilterToggleRow } from '@/components/sidebar/worktree-list/controls/FilterToggleRow'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { useHideBotFilterOffered } from './use-hide-bot-filter-offered'

/** Workspace options › Filters row for a bot's workspaces; only bots on this computer have them. */
export function HideBotCreatedFilterRow(): React.JSX.Element | null {
  const t = useTranslate()
  const hide = useAppStoreKey('hideBotCreatedWorkspaces')
  const setHide = appStoreActions.setHideBotCreatedWorkspaces
  if (!useHideBotFilterOffered()) {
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
