import {
  ArrowRightCircle,
  BookOpen,
  Link2,
  ListTodo,
  MessageSquarePlus,
  type LucideIcon
} from 'lucide-react'

import { LinearApiKeyDialog } from '@/components/integrations/task-trackers/linear-api-key-dialog'
import { LinearIcon } from '@/components/icons/LinearIcon'
import { Button } from '@/components/ui/button'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { ORCA_LINEAR_SKILL_NAME } from '@/lib/skills/installation/agent-feature-skill-names'
import { getLinearUsageExamples } from '@/lib/work-items/linear/linear-usage-examples'
import type { SkillUsageExample } from '@/lib/skills/examples/skill-usage-example'
import { usePickedIntegrationConnections } from '@/components/integrations/task-trackers/task-tracker-host-adapters'
import { TrackerAccessButton, useHostDialogOpen } from '../../tasks/TaskSourceStepRow'
import { hasUsableLinearAccess } from '#shared/linear/linear-usable-access'
import { useLinearProviderConnected } from '@/lib/work-items/linear/useLinearProviderConnected'
import { normalizeVisibleTaskProviders } from '#shared/work-items/task-providers'
import {
  getProviderRuntimeContextKey,
  useProviderRuntimeSessionGeneration
} from '@/runtime/hosts/observations/provider-runtime-context'
import { recomputeOn } from '@/lib/recompute-on'
import { AgentSkillSetupPanel } from '../../../skills/setup/AgentSkillSetupPanel'
import { LinearAgentSkillGuide } from './LinearAgentSkillGuide'
import { LinearAgentSkillNotes } from './LinearAgentSkillNotes'
import { getLinearAgentSkillPaneSearchEntries } from './linear-agent-skill-search'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { SkillUsageExamplesSection } from '../../../skills/examples/SkillUsageExamplesSection'
import { LINEAR_INTEGRATION_SECTION_ID } from '../../../integrations/task-trackers/task-provider-integration-section-ids'
import { useLinearAgentSkillSetup } from '../../../../hooks/skills/installation/use-linear-agent-skill-setup'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'

const LINEAR_EXAMPLE_ICONS: Record<string, LucideIcon> = {
  'read-ticket': BookOpen,
  'post-update': MessageSquarePlus,
  'move-state': ArrowRightCircle,
  'attach-pr': Link2,
  'triage-followups': ListTodo
}

function resolveLinearExampleIcon(example: SkillUsageExample): LucideIcon {
  return LINEAR_EXAMPLE_ICONS[example.id] ?? LinearIcon
}

export function LinearAgentSkillPane(): React.JSX.Element {
  const t = useTranslate()
  const openSettingsPage = appStoreActions.openSettingsPage
  const openSettingsTarget = appStoreActions.openSettingsTarget
  const settings = useAppStoreKey('settings')
  const linearStatusChecked = useAppStoreKey('linearStatusChecked')
  const linearStatusContextKey = useAppStoreKey('linearStatusContextKey')
  const { linear: picked } = usePickedIntegrationConnections()
  const defaultLinearConnected = useLinearProviderConnected()
  const linearConnected = picked ? hasUsableLinearAccess(picked.status) : defaultLinearConnected
  const checkLinearConnection = appStoreActions.checkLinearConnection
  const [linearKeyDialogOpen, setLinearKeyDialogOpen] = useHostDialogOpen(picked?.hostKey)
  const skillSetup = useLinearAgentSkillSetup()

  const openTaskSources = (): void => {
    openSettingsPage()
    openSettingsTarget({ pane: 'tasks', repoId: null })
  }

  const openIntegrationSettings = (): void => {
    openSettingsPage()
    openSettingsTarget({
      pane: 'integrations',
      repoId: null,
      sectionId: LINEAR_INTEGRATION_SECTION_ID
    })
  }

  const visibleInTasks = normalizeVisibleTaskProviders(settings?.visibleTaskProviders).includes(
    'linear'
  )
  const providerRuntimeSessionGeneration = useProviderRuntimeSessionGeneration()
  const providerRuntimeContextKey = recomputeOn([providerRuntimeSessionGeneration], () =>
    getProviderRuntimeContextKey(settings)
  )
  const connectionChecking = picked
    ? picked.checking
    : linearStatusContextKey !== providerRuntimeContextKey || !linearStatusChecked

  const renderSkillRow = (title: string, description: string): React.JSX.Element => (
    <AgentSkillSetupPanel
      variant="checklist"
      title={title}
      description={description}
      skillNames={[ORCA_LINEAR_SKILL_NAME]}
      installedSkillNames={[skillSetup.updateSkillName]}
      installed={skillSetup.skillInstalled}
      loading={skillSetup.skillLoading}
      error={skillSetup.error}
      installDisabled={skillSetup.installDisabled}
      onRecheck={skillSetup.refreshSkill}
      freshnessSkillName={skillSetup.freshnessSkillName}
    />
  )

  return (
    <SearchableSetting
      title={t('auto.components.settings.LinearAgentSkillPane.title', 'Linear')}
      description={t(
        'auto.components.settings.LinearAgentSkillPane.description',
        'Browse issues, start linked workspaces and update tickets with /orca-linear.'
      )}
      keywords={getLinearAgentSkillPaneSearchEntries()[0].keywords}
      className="space-y-10"
    >
      <LinearAgentSkillGuide
        readiness={{
          connected: linearConnected,
          checking: connectionChecking,
          unavailable: Boolean(picked?.unreachableNote),
          skillInstalled: skillSetup.skillInstalled,
          skillChecking: skillSetup.skillChecking,
          skillUnverifiable: skillSetup.skillUnverifiable,
          visible: visibleInTasks
        }}
        onOpenTaskSources={openTaskSources}
        connectNote={picked?.unreachableNote ?? picked?.writeBlockedNote}
        connectAction={
          <TrackerAccessButton
            picked={picked}
            connected={linearConnected}
            manageLabel={t(
              'auto.components.settings.LinearAgentSkillGuide.manageKeys',
              'Manage keys'
            )}
            addLabel={t('auto.components.settings.LinearAgentSkillGuide.addAccess', 'Add access')}
            className="ml-auto shrink-0"
            onManage={openIntegrationSettings}
            onAdd={() => setLinearKeyDialogOpen(true)}
          />
        }
        renderSkillRow={renderSkillRow}
      />

      <SkillUsageExamplesSection
        heading={t('auto.components.settings.LinearAgentSkillPane.howToUse', 'Example prompts')}
        description={t(
          'auto.components.settings.LinearAgentSkillPane.howToUseDescription',
          'Click to copy a prompt for a linked worktree with the Linear skill installed.'
        )}
        examples={getLinearUsageExamples()}
        resolveIcon={resolveLinearExampleIcon}
        slashCommand={`/${ORCA_LINEAR_SKILL_NAME}`}
      />

      <LinearAgentSkillNotes />

      <p className="px-1 text-xs text-muted-foreground">
        {t(
          'auto.components.settings.LinearAgentSkillPane.manageConnectionHint',
          'Review connected Linear workspaces and API keys in'
        )}{' '}
        <Button
          type="button"
          variant="link"
          size="sm"
          className="h-auto p-0 text-xs align-baseline"
          onClick={openIntegrationSettings}
        >
          {t('auto.components.settings.LinearAgentSkillPane.manageConnectionLink', 'Integrations')}
        </Button>
      </p>

      <LinearApiKeyDialog
        // A typed key and a pending answer belong to the host the dialog was opened for.
        key={picked?.hostKey}
        host={picked?.dialogHost}
        open={linearKeyDialogOpen}
        onOpenChange={setLinearKeyDialogOpen}
        connectLabel={t('auto.components.settings.LinearAgentSkillGuide.addAccess', 'Add access')}
        onConnected={picked ? undefined : () => void checkLinearConnection(true)}
      />
    </SearchableSetting>
  )
}
