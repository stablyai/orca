import { expect, it } from 'vitest'
import type { PluginCapabilityKind } from '../../../shared/plugins/capabilities/plugin-capabilities'
import { testPluginManifest } from '../plugin-service.test-fixture'
import { resolvePluginServiceHostCallPolicy } from './plugin-service-host-call'
import { PluginAuditLog } from '../logging/plugin-audit-log'

it('gives a worker that an update replaced no capability the update added', () => {
  const updated = {
    pluginKey: 'samples.demo',
    rootDir: '/plugins/samples.demo',
    isDev: false,
    manifest: testPluginManifest({
      id: 'demo',
      main: 'worker.js',
      capabilities: [{ kind: 'storage:own' }, { kind: 'agent:launch' }]
    }),
    consentFingerprint: 'consent-fingerprint',
    contentHash: null
  }
  const grants = (grantedCapabilities?: PluginCapabilityKind[]) =>
    resolvePluginServiceHostCallPolicy({
      pluginKey: updated.pluginKey,
      caller: grantedCapabilities && { worker: { grantedCapabilities } },
      findApprovedPlugin: () => updated,
      runtimeDelegate: null,
      pluginsDataDir: '',
      desktop: null,
      panels: null,
      sinks: {},
      audit: new PluginAuditLog('')
    }).grantedCapabilities

  expect(grants(['storage:own', 'secrets:own'])).toEqual(['storage:own'])
  expect(grants()).toEqual(['storage:own', 'agent:launch'])
})
