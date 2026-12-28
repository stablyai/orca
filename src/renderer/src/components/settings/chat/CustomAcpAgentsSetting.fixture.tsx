import type { AcpRegistryCatalogResult } from '#shared/acp/acp-registry-types'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { AcpRegistryAgentDialog } from './AcpRegistryAgentDialog'
import { CustomAcpAgentsSetting } from './CustomAcpAgentsSetting'
import { CustomAcpAgentDialog } from './CustomAcpAgentDialog'
import { LOCAL_SETTINGS_HOST_SCOPE } from '@/runtime/hosts/selection/settings-host-scope'

function svgDataUrl(svg: string): string {
  return `data:image/svg+xml;base64,${btoa(svg)}`
}

const SAMPLE_VIBE_ICON = svgDataUrl(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"><path d="M3 4h4v4H3zm14 0h4v4h-4zM3 8h8v4H3zm10 0h8v4h-8zM3 12h18v4H3zm0 4h4v4H3zm7 0h4v4h-4zm7 0h4v4h-4z"/></svg>'
)
const SAMPLE_AMP_ICON = svgDataUrl(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2 3 21h4.5l1.8-4h5.4l1.8 4H21L12 2zm0 7.2L13.7 13h-3.4L12 9.2z"/></svg>'
)
const SAMPLE_PI_ICON = svgDataUrl(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"><path d="M4 5h16v3h-3v11h-3V8h-4v11H7V8H4V5z"/></svg>'
)

const SAMPLE_CATALOG: AcpRegistryCatalogResult = {
  target: 'darwin-aarch64',
  agents: [
    {
      id: 'mistral-vibe',
      name: 'Mistral Vibe',
      version: '3.1.4',
      description: "Mistral's open-source CLI coding agent",
      icon: SAMPLE_VIBE_ICON,
      binary: {
        target: 'darwin-aarch64',
        archive: 'https://example.com/vibe-acp-darwin-aarch64.tar.gz',
        cmd: './vibe-acp',
        args: [],
        sha256: '4492735d66b615cb321e19e762199df957744ff9f8e7cccaf39fbebd55cad8a0'
      }
    },
    {
      id: 'amp-acp',
      name: 'Amp',
      version: '0.13.0',
      description: 'ACP wrapper for Amp — the frontier coding agent',
      icon: SAMPLE_AMP_ICON,
      binary: {
        target: 'darwin-aarch64',
        archive: 'https://example.com/amp-acp-darwin-aarch64.tar.gz',
        cmd: './amp-acp',
        args: [],
        sha256: 'ca3315e3e54ea85c7e5db09d19a1908cd2ea149c8e83a728cefb814c7a490edf'
      }
    },
    {
      id: 'pi-acp',
      name: 'pi ACP',
      version: '0.0.35',
      description: 'ACP adapter for the pi coding agent',
      icon: SAMPLE_PI_ICON,
      npx: { package: 'pi-acp@0.0.35', args: [] }
    },
    {
      id: 'fast-agent',
      name: 'fast-agent',
      version: '0.10.66',
      description: 'Python multi-agent workflow CLI with native ACP support',
      uvx: { package: 'fast-agent-acp==0.10.66', args: ['-x'] }
    },
    {
      id: 'opencode',
      name: 'OpenCode',
      version: '2.4.2',
      description: 'The open source coding agent',
      builtInAgent: 'opencode'
    }
  ]
}

function CustomAcpPreview(): React.JSX.Element | null {
  const settings = useAppStoreKey('settings')
  return settings ? (
    <div className="settings-view-shell p-6">
      <CustomAcpAgentsSetting
        settings={settings}
        updateSettings={appStoreActions.updateSettings}
        hostScope={LOCAL_SETTINGS_HOST_SCOPE}
      />
    </div>
  ) : null
}

export const empty = defineFixture({
  width: 720,
  render: () => <CustomAcpPreview />
})

export const configured = defineFixture({
  width: 720,
  setup: () => {
    const state = useAppStore.getState()
    if (state.settings) {
      useAppStore.setState({
        settings: {
          ...state.settings,
          customAcpAgents: [
            {
              id: 'mistral-vibe-acp',
              name: 'Mistral Vibe',
              command:
                '/Users/demo/Library/Application Support/Orca/agent-runtimes/custom-acp/mistral-vibe/3.1.4/vibe-acp',
              args: [],
              iconUrl: SAMPLE_VIBE_ICON,
              iconMonochrome: true,
              registry: { id: 'mistral-vibe', version: '3.1.4', distribution: 'binary' }
            },
            {
              id: 'pi-acp',
              name: 'pi ACP',
              command: 'npx',
              args: ['-y', 'pi-acp@0.0.35'],
              iconUrl: SAMPLE_PI_ICON,
              iconMonochrome: true,
              registry: { id: 'pi-acp', version: '0.0.35', distribution: 'npx' }
            },
            {
              id: 'opencode-acp',
              name: 'OpenCode (BYO)',
              command: 'opencode',
              args: ['acp'],
              env: { LOG_LEVEL: 'info' }
            }
          ]
        }
      })
    }
  },
  render: () => <CustomAcpPreview />
})

export const registryCatalog = defineFixture({
  width: 960,
  render: () => (
    <AcpRegistryAgentDialog
      open
      onOpenChange={() => {}}
      target={{ kind: 'local' }}
      hostLabel="This computer"
      configuredAgents={[
        {
          id: 'mistral-vibe-acp',
          name: 'Mistral Vibe',
          command: 'vibe-acp',
          args: [],
          iconUrl: SAMPLE_VIBE_ICON,
          iconMonochrome: true,
          registry: { id: 'mistral-vibe', version: '3.1.4', distribution: 'binary' }
        }
      ]}
      initialCatalog={SAMPLE_CATALOG}
      onSaveAgent={async () => {}}
      onManageAgent={() => {}}
    />
  )
})

export const registryInstall = defineFixture({
  width: 720,
  render: () => (
    <AcpRegistryAgentDialog
      open
      onOpenChange={() => {}}
      target={{ kind: 'local' }}
      hostLabel="This computer"
      configuredAgents={[]}
      initialCatalog={SAMPLE_CATALOG}
      initialStep={{ kind: 'install', entry: SAMPLE_CATALOG.agents[1]! }}
      onSaveAgent={async () => {}}
      onManageAgent={() => {}}
    />
  )
})

export const addDialog = defineFixture({
  width: 720,
  render: () => (
    <CustomAcpAgentDialog
      open
      onOpenChange={() => {}}
      existingIds={['opencode-acp']}
      target={{ kind: 'local' }}
      onSave={() => {}}
    />
  )
})

export const customCliForm = defineFixture({
  width: 720,
  render: () => (
    <AcpRegistryAgentDialog
      open
      onOpenChange={() => {}}
      target={{ kind: 'local' }}
      hostLabel="This computer"
      configuredAgents={[]}
      configuredCliAgents={[]}
      initialCatalog={SAMPLE_CATALOG}
      initialStep={{ kind: 'custom', mode: 'cli' }}
      onSaveAgent={async () => {}}
      onSaveCliAgent={async () => {}}
      onManageAgent={() => {}}
    />
  )
})
