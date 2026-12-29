import { useTranslate } from '@/i18n/use-translate'
import { projectHasOpenTerminals } from '@/runtime/hosts/container/move-project-to-container'
import { useMoveProjectToContainer } from '@/runtime/hosts/container/use-move-project-to-container'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { Project } from '#shared/project/project-types'
import { Button } from '../../../ui/button'
import { SettingsRow } from '../../form-controls/SettingsFormControls'
import { SettingsGroup } from '../../section-layout/SettingsGroup'

export function RepositoryContainerSection({ project }: { project: Project }): React.JSX.Element {
  const t = useTranslate()
  const { moving, move } = useMoveProjectToContainer()
  const hasOpenTerminals = useAppStoreFields(
    ['projectHostSetups', 'tabsByWorktree', 'ptyIdsByTabId', 'agentStatusByPaneKey'],
    (state) => projectHasOpenTerminals(state, project.id)
  )

  return (
    <SettingsGroup title={t('containerHost.title', 'Sandbox')}>
      <SettingsRow
        label={t('containerHost.label', 'Linux container')}
        description={
          hasOpenTerminals
            ? t('containerHost.closeTerminals', 'Close the terminals of this project first.')
            : t(
                'containerHost.description',
                'Git, terminals and agents of this project run in a container that sees only the files of this project. The first start takes a few minutes.'
              )
        }
        control={
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={moving || hasOpenTerminals}
            onClick={() => void move(project)}
          >
            {moving
              ? t('containerHost.moving', 'Starting container…')
              : t('containerHost.move', 'Run in container')}
          </Button>
        }
      />
    </SettingsGroup>
  )
}
