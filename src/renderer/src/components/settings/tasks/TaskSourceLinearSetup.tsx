import {
  LinearApiKeyDialog,
  linearKeyStorageCopy
} from '@/components/integrations/task-trackers/linear-api-key-dialog'
import { Button } from '@/components/ui/button'
import { ORCA_LINEAR_SKILL_NAME } from '@/lib/skills/installation/agent-feature-skill-names'
import { AgentSkillSetupPanel } from '../../skills/setup/AgentSkillSetupPanel'
import { TaskSourceShowInTasksStep } from './TaskSourceShowInTasksStep'
import type { PickedLinearConnection } from '../integrations/picked-integration-connections'
import { TaskSourceStepRow } from './TaskSourceStepRow'
import { TrackerAccessButton, useHostDialogOpen } from './TrackerAccessButton'
import { useLinearAgentSkillSetup } from '../../../hooks/skills/installation/use-linear-agent-skill-setup'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'

type TaskSourceLinearSetupProps = {
  /** The picked host's own access; undefined while the default host owns it. */
  picked?: PickedLinearConnection
  connected: boolean
  checking: boolean
  visible: boolean
  onToggleVisible: () => void
  onOpenIntegrations: () => void
  canHide: boolean
}

export function TaskSourceLinearSetup({
  picked,
  connected,
  checking,
  visible,
  onToggleVisible,
  onOpenIntegrations,
  canHide
}: TaskSourceLinearSetupProps): React.JSX.Element {
  const t = useTranslate()
  const checkLinearConnection = appStoreActions.checkLinearConnection
  const recheck = picked ? picked.recheck : () => void checkLinearConnection(true)
  const [dialogOpen, setDialogOpen] = useHostDialogOpen(picked?.hostKey)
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
          description={
            picked?.unreachableNote ??
            picked?.writeBlockedNote ??
            t(
              'auto.components.settings.TaskSourceLinearSetup.connectDescription',
              'Add a personal API key to browse issues and start workspaces with ticket details.'
            )
          }
          action={
            <TrackerAccessButton
              picked={picked}
              connected={connected}
              manageLabel={t(
                'auto.components.settings.TaskSourceLinearSetup.manageAccess',
                'Manage keys'
              )}
              addLabel={t(
                'auto.components.settings.TaskSourceLinearSetup.addAccess',
                'Add Linear access'
              )}
              onManage={onOpenIntegrations}
              onAdd={() => setDialogOpen(true)}
            />
          }
        >
          {picked?.unreachableNote ? null : connected ? (
            <p className="text-[11px] text-muted-foreground">
              {picked
                ? linearKeyStorageCopy(picked.dialogHost, t)
                : t(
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
              disabled={picked?.rechecking}
              onClick={recheck}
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
            'Let agents use /orca-linear to read and update tickets and link pull or merge requests.'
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
              skillNames={[ORCA_LINEAR_SKILL_NAME]}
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
        // A typed key and a pending answer belong to the host the dialog was opened for.
        key={picked?.hostKey}
        host={picked?.dialogHost}
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        connectLabel={t(
          'auto.components.settings.TaskSourceLinearSetup.addAccess',
          'Add Linear access'
        )}
        onConnected={picked ? undefined : recheck}
      />
    </>
  )
}
