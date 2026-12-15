<<<<<<< HEAD
import { useAppStore } from '@/store/index'
import { TOPO_CLI_SKILL_NAME } from '@/lib/skills/installation/agent-feature-skill-names'
=======
import { ORCA_CLI_SKILL_NAME } from '@/lib/skills/installation/agent-feature-skill-names'
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
import { AgentSkillSetupPanel } from '../../skills/setup/AgentSkillSetupPanel'
import type { useMobileEmulatorAgentSetupState } from './use-mobile-emulator-agent-setup-state'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'

type MobileEmulatorAgentSetupGuideStepsProps = {
  setup: ReturnType<typeof useMobileEmulatorAgentSetupState>
}

export function MobileEmulatorAgentSetupGuideSteps({
  setup
}: MobileEmulatorAgentSetupGuideStepsProps): React.JSX.Element {
  const t = useTranslate()
  const recordFeatureInteraction = appStoreActions.recordFeatureInteraction

  return (
    <div className="py-2.5">
      <p className="text-sm font-medium">
        {t(
          'auto.components.emulator.pane.MobileEmulatorAgentSetupGuideSteps.21f5687c07',
          'Topo CLI skill'
        )}
      </p>
      <AgentSkillSetupPanel
        variant="inline"
        hideHeader
        className="min-w-0"
        title={t(
          'auto.components.emulator.pane.MobileEmulatorAgentSetupGuideSteps.21f5687c07',
          'Topo CLI skill'
        )}
        description={t(
          'auto.components.emulator.pane.MobileEmulatorAgentSetupGuideSteps.64fb057667',
          'Teaches agents the topo emulator commands for this worktree.'
        )}
        skillNames={[TOPO_CLI_SKILL_NAME]}
        target={setup.skillRuntime.bundledSkillTarget}
        terminalRuntime={setup.skillRuntime.agentRuntime}
        installDisabled={Boolean(setup.skillRuntime.installDisabledReason)}
        installed={setup.cliSkillInstalled}
        loading={setup.cliSkillLoading || setup.setupRechecking}
        error={setup.cliSkillError}
        showInstallWhenInstalled={!setup.cliSkillInstalled}
        onBeforeInstall={() => {
          recordFeatureInteraction('mobile-emulator-agent-setup')
        }}
        onRecheck={() => {
          recordFeatureInteraction('mobile-emulator-agent-setup')
          void setup.recheckSetup()
        }}
      />
    </div>
  )
}
