import { useState } from 'react'
import {
  LinearApiKeyDialog,
  type LinearApiKeyDialogHost
} from '@/components/integrations/task-trackers/linear-api-key-dialog'
import { Button } from '@/components/ui/button'
import { ORCA_LINEAR_SKILL_NAME } from '@/lib/skills/installation/agent-feature-skill-names'
import { AgentSkillSetupPanel } from '../../skills/setup/AgentSkillSetupPanel'
import { TaskSourceShowInTasksStep } from './TaskSourceShowInTasksStep'
import { TaskSourceStepRow } from './TaskSourceStepRow'
import type { LinearAgentSkillSetupState } from '../../../hooks/skills/installation/use-linear-agent-skill-setup'
import { useTranslate } from '@/i18n/use-translate'

type TaskSourceLinearSetupProps = {
  connected: boolean
  checking: boolean
  unavailable?: boolean
  unreachableNote?: string | null
  writeBlockedNote?: string | null
  hostKey: string
  dialogHost?: LinearApiKeyDialogHost
  rechecking?: boolean
  onRecheckConnection: () => void
  skillSetup: LinearAgentSkillSetupState
  visible: boolean
  onToggleVisible: () => void
  onOpenIntegrations: () => void
  canHide: boolean
}

export function TaskSourceLinearSetup({
  connected,
  checking,
  unavailable = false,
  unreachableNote,
  writeBlockedNote,
  hostKey,
  dialogHost,
  rechecking = false,
  onRecheckConnection,
  skillSetup,
  visible,
  onToggleVisible,
  onOpenIntegrations,
  canHide
}: TaskSourceLinearSetupProps): React.JSX.Element {
  const t = useTranslate()
  const [dialogOpen, setDialogOpen] = useState(false)
  const [shownHostKey, setShownHostKey] = useState(hostKey)
  if (shownHostKey !== hostKey) {
    setShownHostKey(hostKey)
    setDialogOpen(false)
  }

  const connectState = checking ? 'in-progress' : connected ? 'done' : 'pending'
  // Skill installation is independent of API connection; gate only first-time installation.
  const skillState = skillSetup.skillChecking
    ? 'in-progress'
    : skillSetup.skillInstalled
      ? 'done'
      : 'pending'
  // Keep scanning or unverifiable panels mounted so errors/warnings stay visible instead of flashing Connect first.
  const skillInstallBlocked =
    !connected &&
    !skillSetup.skillInstalled &&
    !skillSetup.skillChecking &&
    !skillSetup.skillUnverifiable

  return (
    <>
      <ol className="divide-y divide-border/50">
        <TaskSourceStepRow
          index={1}
          state={connectState}
          title={t('auto.components.settings.TaskSourceLinearSetup.connectTitle', 'Connect Linear')}
          description={
            unreachableNote ??
            writeBlockedNote ??
            t(
              'auto.components.settings.TaskSourceLinearSetup.connectDescription',
              'Add a Personal API key so Orca can browse issues and open workspaces with ticket context.'
            )
          }
          action={
            unavailable ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={rechecking}
                onClick={onRecheckConnection}
              >
                {t('auto.components.settings.TaskSourceLinearSetup.recheck', 'Re-check connection')}
              </Button>
            ) : (
              <Button
                type="button"
                size="sm"
                variant={connected ? 'outline' : 'default'}
                disabled={!connected && (checking || writeBlockedNote != null)}
                onClick={connected ? onOpenIntegrations : () => setDialogOpen(true)}
              >
                {connected
                  ? t('auto.components.settings.TaskSourceLinearSetup.manageAccess', 'Manage keys')
                  : t(
                      'auto.components.settings.TaskSourceLinearSetup.addAccess',
                      'Add Linear access'
                    )}
              </Button>
            )
          }
        >
          {connected ? (
            <p className="text-[11px] text-muted-foreground">
              {t(
                'auto.components.settings.TaskSourceLinearSetup.connectedHint',
                'Workspaces and keys are stored for the active runtime. You can add more access any time.'
              )}
            </p>
          ) : !unavailable ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs"
              disabled={rechecking}
              onClick={onRecheckConnection}
            >
              {t('auto.components.settings.TaskSourceLinearSetup.recheck', 'Re-check connection')}
            </Button>
          ) : null}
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
            'Gives agents /orca-linear to read tickets, post updates, move states, and attach pull or merge requests.'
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
              target={skillSetup.bundledSkillTarget}
              terminalRuntime={skillSetup.terminalRuntime}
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
        key={hostKey}
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        host={dialogHost}
        connectLabel={t(
          'auto.components.settings.TaskSourceLinearSetup.addAccess',
          'Add Linear access'
        )}
        onConnected={dialogHost ? undefined : onRecheckConnection}
      />
    </>
  )
}
