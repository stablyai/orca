import { List } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../ui/button'
import { Label } from '../../ui/label'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { useWorkspaceCleanupSettingsSearchParts } from './workspace-cleanup-settings-search'
import { appStoreActions } from '@/store/actions'

/** Deleting workspaces by hand, whether or not any rule is on. */
export function WorkspaceCleanupManualSection(): React.JSX.Element {
  const t = useTranslate()
  const openModal = appStoreActions.openModal
  const search = useWorkspaceCleanupSettingsSearchParts()
  return (
    <SettingsGroup title={t('components.settings.workspaceCleanup.manual.title', 'Manual cleanup')}>
      <SearchableSetting {...search.review}>
        {/* The text keeps a minimum width, so a narrow pane wraps the button under it. */}
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
          <div className="min-w-[min(15rem,100%)] flex-1 space-y-1">
            <Label className="select-text">
              {t('components.settings.workspaceCleanup.manual.label', 'Delete workspaces you pick')}
            </Label>
            <p className="select-text text-xs text-muted-foreground">{search.review.description}</p>
          </div>
          <Button
            variant="secondary"
            size="sm"
            className="h-auto min-h-8 max-w-full whitespace-normal"
            onClick={() => openModal('workspace-cleanup')}
          >
            <List className="size-3.5" />
            {search.review.title}
          </Button>
        </div>
      </SearchableSetting>
    </SettingsGroup>
  )
}
