import { toast } from 'sonner'
import type { Translate } from '@/i18n/use-translate'
import { formatCliUserFacingDetail } from '@/lib/cli/cli-user-facing-detail'
import {
  ORCHESTRATION_ENABLED_STORAGE_KEY,
  ORCHESTRATION_SETUP_DISMISSED_STORAGE_KEY,
  notifyOrchestrationSetupStateChanged
} from '@/lib/skills/orchestration-setup-state'
import { installCliFromFeatureTip } from './feature-tip-cli-install-action'
import {
  trackOrcaCliFeatureTipSetupClicked,
  trackOrcaCliFeatureTipSetupResult
} from './feature-tip-telemetry'

export type CliTipTelemetrySource = Parameters<typeof trackOrcaCliFeatureTipSetupClicked>[0]

function enableOrchestrationSkillSetup(): void {
  localStorage.setItem(ORCHESTRATION_ENABLED_STORAGE_KEY, '1')
  localStorage.removeItem(ORCHESTRATION_SETUP_DISMISSED_STORAGE_KEY)
  notifyOrchestrationSetupStateChanged()
}

/** Installs the `orca` command and says how it went; a tip closed meanwhile only records the result. */
export async function setUpCliFromFeatureTip({
  source,
  t,
  stillWanted,
  setBusy,
  onInstalled,
  onNeedsAttention
}: {
  source: CliTipTelemetrySource
  t: Translate
  stillWanted: () => boolean
  setBusy: (busy: boolean) => void
  onInstalled: () => void
  onNeedsAttention: () => void
}): Promise<void> {
  trackOrcaCliFeatureTipSetupClicked(source)
  setBusy(true)
  try {
    const result = await installCliFromFeatureTip(() => window.api.cli.install())
    if (result.kind === 'installed') {
      trackOrcaCliFeatureTipSetupResult(source, 'installed')
      if (!stillWanted()) {
        return
      }
      enableOrchestrationSkillSetup()
      toast.success(
        t('auto.components.feature.tips.FeatureTipsModal.ce13a742d0', 'Registered `orca` in PATH.')
      )
      onInstalled()
      return
    }

    trackOrcaCliFeatureTipSetupResult(source, 'needs_attention')
    if (!stillWanted()) {
      return
    }
    toast.warning(
      t('auto.components.feature.tips.FeatureTipsModal.1da82af45b', 'Orca CLI needs attention'),
      {
        description:
          formatCliUserFacingDetail(result.status.detail) ||
          t(
            'auto.components.feature.tips.FeatureTipsModal.d1a86c7eb5',
            'Open Settings to finish CLI setup.'
          )
      }
    )
    onNeedsAttention()
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : t(
            'auto.components.feature.tips.FeatureTipsModal.cliInstallFailed',
            'Failed to install Orca CLI.'
          )
    if (
      import.meta.env.DEV &&
      message.includes('Development mode uses a generated launcher for validation only')
    ) {
      trackOrcaCliFeatureTipSetupResult(source, 'dev_preview')
      if (!stillWanted()) {
        return
      }
      enableOrchestrationSkillSetup()
      toast.info(
        t(
          'auto.components.feature.tips.FeatureTipsModal.53905bd076',
          'Development preview: opening skills setup terminal.'
        )
      )
      onInstalled()
      return
    }

    trackOrcaCliFeatureTipSetupResult(source, 'failed')
    if (stillWanted()) {
      toast.error(formatCliUserFacingDetail(message) || message)
    }
  } finally {
    if (stillWanted()) {
      setBusy(false)
    }
  }
}
