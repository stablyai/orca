import { useState } from 'react'
import { LinearApiKeyDialog } from '@/components/integrations/task-trackers/linear-api-key-dialog'
import { Button } from '@/components/ui/button'
<<<<<<< HEAD
import { useAppStore } from '@/store/index'
import { TOPO_LINEAR_SKILL_NAME } from '@/lib/skills/installation/agent-feature-skill-names'
=======
import { ORCA_LINEAR_SKILL_NAME } from '@/lib/skills/installation/agent-feature-skill-names'
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
import { AgentSkillSetupPanel } from '../../skills/setup/AgentSkillSetupPanel'
import { TaskSourceShowInTasksStep } from './TaskSourceShowInTasksStep'
import { TaskSourceStepRow } from './TaskSourceStepRow'
import { useLinearAgentSkillSetup } from '../../../hooks/skills/installation/use-linear-agent-skill-setup'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'

type TaskSourceLinearSetupProps = {
  connected: boolean
  checking: boolean
  visible: boolean
  onToggleVisible: () => void
  onOpenIntegrations: () => void
  canHide: boolean
}

export function TaskSourceLinearSetup({
  connected,
  checking,
  visible,
  onToggleVisible,
  onOpenIntegrations,
  canHide
}: TaskSourceLinearSetupProps): React.JSX.Element {
  const t = useTranslate()
  const checkLinearConnection = appStoreActions.checkLinearConnection
  const [dialogOpen, setDialogOpen] = useState(false)
  const skillSetup = useLinearAgentSkillSetup()

  const connectState = checking ? 'in-progress' : connected ? 'done' : 'pending'
  // Skill installation is independent of API connection; gate only first-time installation.
  const skillState = skillSetup.skillChecking
    ? 'in-progress'
    : skillSetup.skillInstalled
      ? 'done'
      : 'pending'
  // Keep scanning panels mounted to avoid flashing Connect first over installed skills.
  const skillInstallBlocked = !connected && !skillSetup.skillInstalled && !skillSetup.skillChecking

  return (
    <>
      <ol className="divide-y divide-border/50">
        <TaskSourceStepRow
          index={1}
          state={connectState}
          title={t('auto.components.settings.TaskSourceLinearSetup.connectTitle', 'Connect Linear')}
          description={t(
            'auto.components.settings.TaskSourceLinearSetup.connectDescription',
            'Add a Personal API key so Topo can browse issues and open workspaces with ticket context.'
          )}
          action={
            <Button
              type="button"
              size="sm"
              variant={connected ? 'outline' : 'default'}
              onClick={connected ? onOpenIntegrations : () => setDialogOpen(true)}
            >
              {connected
                ? t('auto.components.settings.TaskSourceLinearSetup.manageAccess', 'Manage keys')
                : t(
                    'auto.components.settings.TaskSourceLinearSetup.addAccess',
                    'Add Linear access'
                  )}
            </Button>
          }
        >
          {connected ? (
            <p className="text-[11px] text-muted-foreground">
              {t(
                'auto.components.settings.TaskSourceLinearSetup.connectedHint',
                'Workspaces and keys are stored for the active runtime. You can add more access any time.'
              )}
            </p>
          ) : (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() => void checkLinearConnection(true)}
            >
              {t('auto.components.settings.TaskSourceLinearSetup.recheck', 'Re-check connection')}
            </Button>
          )}
        </TaskSourceStepRow>

        <TaskSourceStepRow
          index={2}
          state={skillState}
          title={t(
            'auto.components.settings.TaskSourceLinearSetup.skillTitle',
            'Install Linear agent skill'
          )}
          description={t(
            'auto.components.settings.TaskSourceLinearSetup.skillDescription',
            'Gives agents /topo-linear to read tickets, post updates, move states, and attach pull or merge requests.'
          )}
          className={skillInstallBlocked ? 'opacity-60' : undefined}
        >
          {skillInstallBlocked ? (
            <p className="text-[11px] text-muted-foreground">
              {t(
                'auto.components.settings.TaskSourceLinearSetup.skillBlocked',
                'Connect Linear first, then install the skill for agents.'
              )}
            </p>
          ) : (
            <AgentSkillSetupPanel
              variant="inline"
              hideHeader
              title={t(
                'auto.components.settings.TaskSourceLinearSetup.skillPanelTitle',
                'Linear skill'
              )}
              description={null}
              skillNames={[TOPO_LINEAR_SKILL_NAME]}
              installedSkillNames={[skillSetup.updateSkillName]}
              installed={skillSetup.skillInstalled}
              loading={skillSetup.skillLoading}
              error={skillSetup.error}
              installDisabled={skillSetup.installDisabled}
              onRecheck={skillSetup.refreshSkill}
              freshnessSkillName={skillSetup.freshnessSkillName}
            />
          )}
        </TaskSourceStepRow>

        <TaskSourceShowInTasksStep
          index={3}
          providerLabel={t('auto.components.settings.TasksPane.09ae2d7c51', 'Linear')}
          visible={visible}
          canHide={canHide}
          onToggleVisible={onToggleVisible}
          description={t(
            'auto.components.settings.TaskSourceLinearSetup.showDescription',
            'Include Linear in the Tasks page source picker and sidebar shortcuts.'
          )}
        />
      </ol>

      <LinearApiKeyDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        connectLabel={t(
          'auto.components.settings.TaskSourceLinearSetup.addAccess',
          'Add Linear access'
        )}
        onConnected={() => {
          void checkLinearConnection(true)
        }}
      />
    </>
  )
}
