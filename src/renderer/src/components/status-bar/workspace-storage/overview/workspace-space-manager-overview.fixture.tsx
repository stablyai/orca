import type { ComponentProps } from 'react'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { WorkspaceSpaceManagerOverview } from './workspace-space-manager-overview'

const LONG_PATH =
  '/home/dev/workspaces/acme_platform/services/billing_reconciliation_worker/packages/ledger_snapshots/fixtures/2024_q3_exports'

type OverviewModel = ComponentProps<typeof WorkspaceSpaceManagerOverview>['model']

function emptyScanModel(): OverviewModel {
  const model: Partial<OverviewModel> = {
    analysis: null,
    isScanning: false,
    scanError: `Could not measure ${LONG_PATH}: permission denied while reading node_modules/.cache (EACCES).`,
    refresh: () => undefined
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the empty state reads only these fields.
  return model as OverviewModel
}

export const longPathScanError = defineFixture({
  width: 480,
  store: { settings: { ...getDefaultSettings('/tmp'), uiLanguage: 'en' } },
  render: () => <WorkspaceSpaceManagerOverview model={emptyScanModel()} />
})
