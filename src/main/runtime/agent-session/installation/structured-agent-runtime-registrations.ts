import { acpListsCommandsAtRest } from '../../../acp/discovery/acp-model-discovery-policy'
import type { AcpLaunchSpec } from '../../../acp/launch/acp-launch-contract'
import { registerAcpRelayAgent } from '../../../acp/process/acp-relay-work-markers'
import { registerReattachableProviderRelayAgent } from '../../../provider-relay/app-provider-relays'
import {
  createLazyStructuredAgentAdapter,
  type LazyAdapterCapabilityFlags
} from './lazy-structured-agent-adapter'
import {
  acpMetadata,
  STRUCTURED_AGENT_RUNTIME_CATALOG,
  type StructuredAgentRuntimeCatalogEntry
} from './structured-agent-runtime-metadata'
import type {
  StructuredAgentAdapterContext,
  StructuredAgentRuntimeAdapter,
  StructuredAgentRuntimeRegistration
} from './structured-agent-runtime-registration-types'

// Register reattachable relay markers without importing the heavy provider adapters upfront.
registerReattachableProviderRelayAgent('claude-code', { provider: 'claude' })
registerReattachableProviderRelayAgent('codex-app-server', { provider: 'codex' })
registerReattachableProviderRelayAgent('pi', { provider: 'pi', opensEnded: true })

const CODEX_CAPABILITIES: LazyAdapterCapabilityFlags = {
  atRestCommands: true,
  copyConversation: true,
  compact: true,
  changeThreadGoal: true,
  rewind: true,
  interruptTurn: true,
  settlePermissionTransition: true,
  readAccountUsage: true,
  manageMcp: true,
  mcpApps: true,
  approveAutoReviewDenial: true,
  catchUpGoneRun: true,
  proveGoneRunUsageLimit: true,
  renameProviderSession: true
}

const CLAUDE_CAPABILITIES: LazyAdapterCapabilityFlags = {
  atRestCommands: true,
  copyConversation: true,
  compact: true,
  forkForRewind: true,
  interruptTurn: true,
  manageMcp: true,
  mcpApps: true,
  catchUpGoneRun: true,
  proveGoneRunUsageLimit: true,
  reconcileAtRestHistory: true,
  proveExternalHistoryAdvance: true,
  forgetAtRestHistory: true,
  nameProviderConversation: true
}

const PI_CAPABILITIES: LazyAdapterCapabilityFlags = {
  atRestCommands: true,
  compact: true,
  reconcileAtRestHistory: true,
  forgetAtRestHistory: true,
  renameProviderSession: true
}

const MUSE_CAPABILITIES: LazyAdapterCapabilityFlags = {
  atRestCommands: true,
  copyConversation: true,
  compact: true,
  changeThreadGoal: true,
  generateText: true,
  interruptTurn: true,
  manageMcp: true,
  renameProviderSession: true
}

const ZCODE_CAPABILITIES: LazyAdapterCapabilityFlags = {
  atRestCommands: true,
  copyConversation: true,
  compact: true,
  changeThreadGoal: true,
  forkForRewind: true,
  generateText: true,
  manageMcp: true
}

function acpCapabilities(spec: AcpLaunchSpec): LazyAdapterCapabilityFlags {
  return {
    atRestCommands: acpListsCommandsAtRest(spec.modelDiscovery),
    copyConversation: true,
    compact: true,
    generateText: true,
    settlePermissionTransition: true,
    reconcileAtRestHistory: Boolean(spec.reconcileAtRestHistory),
    forgetAtRestHistory: Boolean(spec.forgetAtRestHistory)
  }
}

function createLazyAcpAdapterFactory(
  spec: AcpLaunchSpec,
  supportsLocation: StructuredAgentRuntimeRegistration['supportsLocation']
): StructuredAgentRuntimeRegistration['createAdapter'] {
  registerAcpRelayAgent(spec)
  return (context: StructuredAgentAdapterContext): StructuredAgentRuntimeAdapter =>
    createLazyStructuredAgentAdapter({
      supportsLocation,
      capabilities: acpCapabilities(spec),
      load: async () =>
        (await import('./acp-runtime-adapter-factory')).createAcpAdapter(spec, context)
    })
}

function registrationWithAdapter(
  entry: StructuredAgentRuntimeCatalogEntry
): StructuredAgentRuntimeRegistration {
  const { supportsLocation } = entry.metadata
  // Keep overrides visible through both the metadata and full-registration views.
  switch (entry.kind) {
    case 'pi':
      return Object.assign(entry.metadata, {
        createAdapter: (context: StructuredAgentAdapterContext) =>
          createLazyStructuredAgentAdapter({
            supportsLocation,
            capabilities: PI_CAPABILITIES,
            load: async () =>
              (
                await import('../../../pi/rpc-runtime-registration')
              ).PI_RPC_RUNTIME_REGISTRATION.createAdapter(context)
          })
      })
    case 'muse':
      return Object.assign(entry.metadata, {
        createAdapter: (context: StructuredAgentAdapterContext) =>
          createLazyStructuredAgentAdapter({
            supportsLocation,
            capabilities: MUSE_CAPABILITIES,
            load: async () =>
              (
                await import('./muse-msp-runtime-registration')
              ).MUSE_MSP_RUNTIME_REGISTRATION.createAdapter(context)
          })
      })
    case 'zcode':
      return Object.assign(entry.metadata, {
        createAdapter: (context: StructuredAgentAdapterContext) =>
          createLazyStructuredAgentAdapter({
            supportsLocation,
            capabilities: ZCODE_CAPABILITIES,
            load: async () =>
              (
                await import('./zcode-runtime-registration')
              ).ZCODE_RUNTIME_REGISTRATION.createAdapter(context)
          })
      })
    case 'codex':
      return Object.assign(entry.metadata, {
        createAdapter: (context: StructuredAgentAdapterContext) =>
          createLazyStructuredAgentAdapter({
            supportsLocation,
            capabilities: CODEX_CAPABILITIES,
            load: async () =>
              (await import('./codex-runtime-adapter-factory')).createCodexAdapter(context)
          })
      })
    case 'claude':
      return Object.assign(entry.metadata, {
        createAdapter: (context: StructuredAgentAdapterContext) =>
          createLazyStructuredAgentAdapter({
            supportsLocation,
            capabilities: CLAUDE_CAPABILITIES,
            load: async () =>
              (await import('./claude-runtime-adapter-factory')).createClaudeAdapter(context)
          })
      })
    case 'acp':
      return Object.assign(entry.metadata, {
        createAdapter: createLazyAcpAdapterFactory(entry.spec, supportsLocation)
      })
  }
}

export const STRUCTURED_AGENT_RUNTIME_REGISTRATIONS: readonly StructuredAgentRuntimeRegistration[] =
  STRUCTURED_AGENT_RUNTIME_CATALOG.map(registrationWithAdapter)

export function createCustomAcpRuntimeRegistration(
  spec: AcpLaunchSpec
): StructuredAgentRuntimeRegistration {
  const metadata = acpMetadata(spec)
  return Object.assign(metadata, {
    createAdapter: createLazyAcpAdapterFactory(spec, metadata.supportsLocation)
  })
}
