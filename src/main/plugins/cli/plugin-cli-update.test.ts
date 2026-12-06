import { expect, it } from 'vitest'
import { buildPluginApprovalRequest } from '../../../shared/plugins/approval/plugin-cli-approval'
import { pluginManifestSchema } from '../../../shared/plugins/manifest/plugin-manifest'
import { updateAllApprovalError } from './plugin-cli-update'

// Why data: a content-only plugin asks for nothing new, so only a move to another repository needs approval.
const manifest = pluginManifestSchema.parse({
  manifestVersion: 2,
  id: 'demo',
  publisher: 'samples',
  name: 'Demo',
  version: '1.1.0',
  execution: 'data',
  license: 'MIT',
  engines: { orca: '>=1.4.248' },
  capabilities: [],
  contributes: {}
})

it('names the access growth on a waiting row, so it reads the same as the structured reason', () => {
  const request = buildPluginApprovalRequest(
    {
      pluginKey: 'samples.demo',
      manifest,
      consentFingerprint: 'fingerprint',
      contentIdentity: 'new-hash',
      isDev: false
    },
    'update',
    {
      update: {
        fromVersion: '1.0.0',
        growth: { capabilities: ['workspace:write'], execution: null, contributions: [] },
        repositoryMoved: null
      }
    }
  )
  const error = updateAllApprovalError({ updates: [], approvals: [request], failed: [] })

  expect(error?.message).toContain(
    `- samples.demo 1.1.0: Updating 1.0.0 → 1.1.0 asks for more access: capability workspace:write. ${request.grants.executionDescription} Fingerprint: ${request.approvalFingerprint}`
  )
  expect(error?.message).not.toContain('different repository')
})
