import { useEffect } from 'react'
import { toast } from 'sonner'
import { Toaster } from '@/components/ui/sonner'
import { usePluginUpdateReviewNoticesStore } from '@/store/plugins/updates/plugin-update-review-toast'
import { PluginUpdateReviewHost } from '../dialogs/PluginUpdateReviewHost'
import type { PluginHostListEntry } from '../../../../../shared/plugins/plugin-list-entry'
import {
  pluginManifestSchema,
  type PluginManifest
} from '../../../../../shared/plugins/manifest/plugin-manifest'
import { defineFixture } from '../../../component-fixtures/component-fixture'

// Why its own file: importing the toast here would load its chunk before the host asks for it.

function manifest(version: string, extensions: string[][]): PluginManifest {
  return pluginManifestSchema.parse({
    manifestVersion: 2,
    id: 'orca-excalidraw',
    publisher: 'stablyai',
    name: 'Excalidraw',
    version,
    execution: 'sandboxed-ui',
    description: 'Draw and edit .excalidraw diagrams.',
    license: 'MIT',
    engines: { orca: '>=1.4.248' },
    capabilities: [],
    contributes: {
      customEditors: extensions.map((ext, index) => ({
        id: `excalidraw-${index}`,
        title: 'Excalidraw',
        extensions: ext,
        entry: 'editor/index.html',
        priority: 'default',
        frame: 'isolated'
      }))
    }
  })
}

const installed: PluginHostListEntry = {
  pluginKey: 'stablyai.orca-excalidraw',
  name: 'Excalidraw',
  publisher: 'stablyai',
  version: '2.1.0',
  status: 'idle',
  execution: 'sandboxed-ui',
  consentFingerprint: 'installed',
  needsReconsent: false,
  isDev: false,
  official: true,
  bundled: false,
  capabilities: [],
  panels: [],
  commands: [],
  hasWorker: false,
  restarts: 0
}

function hoverSetup(): void {
  window.api.plugins.list = async () => [installed]
  window.api.plugins.getInstalledManifest = async () =>
    manifest('2.1.0', [['.excalidraw', '.excalidraw.json']])
  window.api.plugins.previewMarketplaceUpdate = async () => ({
    marketplaceSourceId: 'official',
    marketplaceName: 'Orca Plugins',
    marketplaceOwner: 'stablyai',
    marketplaceCommit: 'c',
    pluginKey: installed.pluginKey,
    source: { kind: 'git', url: 'https://github.com/stablyai/orca-excalidraw.git', ref: 'v2.3.1' },
    resolvedCommit: 'd'.repeat(40),
    contentHash: 'e'.repeat(64),
    consentFingerprint: 'next',
    manifest: manifest('2.3.1', [
      ['.excalidraw', '.excalidraw.json'],
      ['.excalidraw.svg'],
      ['.excalidraw.png']
    ]),
    official: true,
    bundled: false,
    accessGrowth: {
      capabilities: [],
      addedCapabilities: [],
      execution: null,
      contributions: ['customEditors']
    }
  })
  usePluginUpdateReviewNoticesStore.setState({
    notices: [
      {
        pluginKey: installed.pluginKey,
        name: installed.name,
        publisher: installed.publisher,
        version: '2.3.1',
        reason: 'access'
      }
    ]
  })
}

/** The real host over a status bar, with another toast already up so the update toast lands in front. */
function HoverCorner(): React.JSX.Element {
  useEffect(() => {
    const id = 'fixture-plugin-hover-other'
    toast('Copied demo-branch to the clipboard', { id, duration: Infinity })
    return () => {
      toast.dismiss(id)
    }
  }, [])
  // transform pins the app's fixed-position toaster to this frame instead of the viewport.
  return (
    <div
      className="relative h-[26rem] overflow-hidden bg-background"
      style={{ transform: 'translateZ(0)' }}
    >
      <div className="absolute inset-x-0 bottom-0 h-10 border-t border-border bg-sidebar" />
      <Toaster />
      <PluginUpdateReviewHost />
    </div>
  )
}

// Scene for tests/component-fixtures/plugin-update-toast-hover.spec.ts at a 600px viewport.
export const stacked = defineFixture({
  width: 600,
  setup: hoverSetup,
  render: () => <HoverCorner />
})
