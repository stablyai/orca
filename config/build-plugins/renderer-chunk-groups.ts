import type { Plugin } from 'vite'
import {
  collectReachableModules,
  normalizeModulePath,
  type MainChunkModule
} from './main-chunk-entry-groups'

const APP_ROOT = '/src/renderer/src/App.tsx'

/** Lazy chunks nearly every main window loads, most of them seconds after launch. */
const STARTUP_LAZY_ROOTS = [
  '/src/renderer/src/app-shell/AppShellDeferredServices.tsx',
  '/src/renderer/src/app-shell/ipc-events/app-lifetime-ipc-bridge.ts',
  '/src/renderer/src/app-shell/startup/reconcile-hydrated-workspace-tab-models.ts',
  '/src/renderer/src/app-shell/workspace-creation/NewWorkspaceComposerModal.tsx',
  '/src/renderer/src/components/activity/sidebar/SidebarAgentsList.tsx',
  '/src/renderer/src/components/file-actions/quick-open/QuickOpen.tsx',
  '/src/renderer/src/components/native-chat/media/visuals/NativeChatVisualGuestThemePublisher.tsx',
  '/src/renderer/src/components/native-chat/pane/routing/StructuredAgentSessionPaneOverlayLayer.tsx',
  '/src/renderer/src/components/right-sidebar/RightSidebar.tsx',
  '/src/renderer/src/components/right-sidebar/file-explorer/panel/FileExplorer.tsx',
  '/src/renderer/src/components/right-sidebar/source-control/sync/useGitStatusPolling.ts',
  '/src/renderer/src/components/sidebar/workspace-card/identity/WorktreeTitleInlineRenameEditor.tsx',
  '/src/renderer/src/components/sidebar/worktree-list/listing/WorktreeList.tsx',
  '/src/renderer/src/components/sidebar/worktree-list/viewport/VirtualizedWorktreeViewport.tsx',
  '/src/renderer/src/components/status-bar/StatusBar.tsx',
  '/src/renderer/src/components/status-bar/resources/ResourceUsageStatusSegment.tsx',
  '/src/renderer/src/components/terminal/workbench/Terminal.tsx',
  '/src/renderer/src/components/worktree-jump/WorktreeJumpPalette.tsx'
]

// These windows never load App, so their own lazy features must not pull in the main window's.
const SECONDARY_WINDOWS = ['popout', 'space', 'pet-window']

// V8 keeps machine code for a whole script's top level once a long loop there gets hot (2 MB for App's).
const HOT_TOP_LEVEL_MODULE = '/node_modules/fflate/'

// Groups are declared before the module graph exists; the build fails if it ever needs more.
const MAX_GROUPS = 400

type ChunkGroup = { name: string; priority: number; test: (id: string) => boolean }

/**
 * Rolldown gives every distinct set of importers its own chunk, so hundreds of lazy features cut
 * the code each window loads anyway into ~1,000 scripts, each with a fixed memory cost. This
 * ignores the other lazy features and keeps together what the same startup roots load.
 */
export function createRendererChunkGrouping(): { plugin: Plugin; groups: ChunkGroup[] } {
  const groupByModuleId = new Map<string, number>()
  const windowByMountModuleId = new Map<string, string>()

  const plugin: Plugin = {
    name: 'orca-renderer-chunk-groups',
    apply: 'build',
    buildEnd(error) {
      groupByModuleId.clear()
      windowByMountModuleId.clear()
      if (error) {
        return
      }
      const modules = new Map<string, MainChunkModule>()
      for (const id of this.getModuleIds()) {
        const info = this.getModuleInfo(id)
        if (info) {
          const { isEntry, importedIds, dynamicallyImportedIds, importers } = info
          modules.set(id, { isEntry, importedIds, dynamicallyImportedIds, importers })
        }
      }
      const getModule = (id: string): MainChunkModule | null => modules.get(id) ?? null
      const findRoot = (suffix: string): string => {
        const root = [...modules.keys()].find((id) => normalizeModulePath(id).endsWith(suffix))
        if (!root) {
          throw new Error(
            `Renderer startup root not found: ${suffix}. Update renderer-chunk-groups.ts`
          )
        }
        return root
      }
      const reach = (root: string): Set<string> => collectReachableModules([root], getModule, false)

      const entryIds = [...modules.keys()].filter((id) => getModule(id)?.isEntry)
      const secondaryIds = SECONDARY_WINDOWS.map((name) => findRoot(`/src/renderer/${name}.html`))
      const appIds = reach(findRoot(APP_ROOT))
      const windows = entryIds.map(reach)
      const secondaryLazy = secondaryIds.map((id) => collectReachableModules([id], getModule, true))
      const lazyRoots = STARTUP_LAZY_ROOTS.map(findRoot).map(reach)

      const countBySignature = new Map<string, number>()
      const signatureByModuleId = new Map<string, string>()
      for (const id of modules.keys()) {
        const inApp = appIds.has(id)
        // A window's own main module mounts it, so no other window may share a chunk with it.
        const mountedBy = entryIds.filter((entry) => getModule(id)?.importers.includes(entry))
        if (mountedBy.length === 1) {
          windowByMountModuleId.set(id, mountedBy[0]!)
        }
        if (entryIds.includes(id) || mountedBy.length > 0) {
          continue
        }
        const lazy = lazyRoots.map((ids) => ids.has(id))
        if (!inApp && !lazy.includes(true)) {
          continue
        }
        // Whatever App imports is already loaded when any lazy root runs.
        const members = [
          inApp,
          ...windows.map((ids) => ids.has(id)),
          ...secondaryLazy.map((ids) => ids.has(id)),
          ...lazy.map((reached) => reached && !inApp)
        ]
        // '2' sorts first, so this group claims the module before one that imports it.
        const prefix = normalizeModulePath(id).includes(HOT_TOP_LEVEL_MODULE) ? '2' : ''
        const signature = prefix + members.map(Number).join('')
        signatureByModuleId.set(id, signature)
        countBySignature.set(signature, members.filter(Boolean).length)
      }

      // A group takes its modules' imports too, so the most widely shared groups must claim theirs first.
      const ordered = [...countBySignature.keys()].sort(
        (left, right) =>
          right.charCodeAt(0) - left.charCodeAt(0) ||
          countBySignature.get(right)! - countBySignature.get(left)! ||
          (left < right ? -1 : 1)
      )
      if (ordered.length > MAX_GROUPS) {
        throw new Error(`Renderer needs ${ordered.length} chunk groups; raise MAX_GROUPS`)
      }
      const groupBySignature = new Map(ordered.map((signature, index) => [signature, index]))
      for (const [id, signature] of signatureByModuleId) {
        groupByModuleId.set(id, groupBySignature.get(signature)!)
      }
    },
    generateBundle: {
      order: 'pre',
      handler(_options, bundle) {
        for (const entry of Object.values(bundle)) {
          if (entry.type !== 'chunk' || !entry.isEntry) {
            continue
          }
          const fileNames = new Set([entry.fileName])
          for (const fileName of fileNames) {
            const chunk = bundle[fileName]
            if (chunk?.type !== 'chunk') {
              continue
            }
            chunk.imports.forEach((imported) => fileNames.add(imported))
            for (const id of chunk.moduleIds) {
              const window = windowByMountModuleId.get(id)
              if (window && window !== entry.facadeModuleId) {
                throw new Error(`${entry.facadeModuleId} would also start ${window} (${fileName})`)
              }
            }
          }
        }
      }
    }
  }

  return {
    plugin,
    groups: Array.from({ length: MAX_GROUPS }, (_, index) => ({
      name: `startup-${index}`,
      priority: MAX_GROUPS - index,
      test: (id: string) => groupByModuleId.get(id) === index
    }))
  }
}
