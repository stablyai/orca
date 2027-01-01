import { Dialog, DialogContent } from '@/components/ui/dialog'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { wslHostAddRefusalText } from '#shared/remote-runtime/wsl-hosts/wsl-host-failure-copy'
import { AddWslHostFormPanel } from './AddWslHostFormPanel'

const LONG_PATH =
  '/home/dev/workspaces/acme_platform/services/billing_reconciliation_worker/packages/ledger_snapshots/2024_q3_exports'

const distros = [
  { name: 'Ubuntu-24.04', state: 'stopped', version: 2, environmentId: null },
  { name: 'Debian', state: 'running', version: 2, environmentId: null }
] as const

const base = {
  distros,
  loading: false,
  refreshing: false,
  selectedDistro: 'Ubuntu-24.04',
  adding: false,
  serverFilesMissing: false,
  onSelectDistro: () => {},
  onRefresh: () => {},
  onSubmit: () => {},
  onCancel: () => {}
}

// A long WSL install stderr wraps inside the Add WSL distro dialog instead of pushing past its edge.
export const longInstallError = defineFixture({
  width: 520,
  render: () => (
    <Dialog open>
      <DialogContent className="sm:max-w-xl">
        <AddWslHostFormPanel
          {...base}
          error={`wsl.exe --import failed with 0x800701bc: WslRegisterDistribution could not import ${LONG_PATH}/orcad: Permission denied`}
        />
      </DialogContent>
    </Dialog>
  )
})

export const nodeDownloadBlocked = defineFixture({
  width: 520,
  render: () => (
    <Dialog open>
      <DialogContent className="sm:max-w-xl">
        <AddWslHostFormPanel
          {...base}
          error={wslHostAddRefusalText('nodeDownload', { distro: 'Ubuntu-24.04' }).text}
          refusal={{
            ok: false,
            kind: 'failed',
            message: '',
            errorCode: 'nodeDownload',
            failureDetail: 'Neither this computer nor the host could download Node.'
          }}
        />
      </DialogContent>
    </Dialog>
  )
})
