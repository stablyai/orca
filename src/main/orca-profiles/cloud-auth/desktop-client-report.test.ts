import { expect, it, vi } from 'vitest'
import type { OrcaCloudCapabilities } from '../../../shared/orca-profiles/orca-cloud-capabilities'
import type { UpdateStatus } from '../../../shared/updater/update-status-types'
import {
  collectAuthorizedDesktopReport,
  setDesktopReportUpdateStatus
} from './desktop-client-report'

vi.mock('../../../shared/app-lifecycle/app-environment', () => ({
  hasAppEnvironment: () => true,
  getAppEnvironment: () => ({ getVersion: () => '1.4.280' })
}))
vi.mock('../../plugins/catalog/required-plugin-failures', () => ({
  getRequiredPluginFailureHeader: () => undefined
}))

const reporting: OrcaCloudCapabilities = {
  flags: { team_settings: true, 'desktop.deviceReporting': true },
  refreshedAt: 1,
  teamPolicy: { orgIds: ['org_team'], reportingOrgIds: ['org_team'] }
}

function updateField(status: UpdateStatus): string | undefined {
  setDesktopReportUpdateStatus(() => status)
  return collectAuthorizedDesktopReport(reporting, undefined)
    ?.['x-orca-client'].split('; ')
    .find((field) => field.startsWith('upd='))
}

it.each([
  [
    'a package manager owns the install',
    { state: 'error', message: 'refused', messageCode: 'linuxPackageExternallyManaged' }
  ],
  [
    'an AppImage copy cannot replace itself',
    { state: 'error', message: 'refused', messageCode: 'appImageNotReplaceable' }
  ],
  [
    'an offer must be installed by hand',
    {
      state: 'available',
      version: '1.4.281',
      changelog: null,
      externallyManaged: true,
      externallyManagedReason: 'appimage-not-replaceable'
    }
  ]
] satisfies [string, UpdateStatus][])('reports a manual update when %s', (_label, status) => {
  expect(updateField(status)).toBe('upd=manual')
})
