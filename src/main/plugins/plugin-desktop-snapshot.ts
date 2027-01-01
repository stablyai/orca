import type { PluginViewDesktop } from './view/plugin-view-desktop'
import type {
  PluginChatInput,
  PluginLinkClick,
  PluginViewRequestBody
} from '#shared/plugins/view/plugin-view-protocol'
import type { PluginDesktopFrameServices } from './workers/host-api/plugin-host-method-bindings'
import { isDeepStrictEqual } from 'node:util'
import type { PluginLanguagePackRegistration } from '#shared/plugins/artifacts/plugin-language-pack-artifact'
import type { PluginFrameTheme } from '#shared/plugins/frames/plugin-frame-bridge'
import type { PluginCommandRegistration } from './commands/plugin-command-registry'
import type { ValidDiscoveredPlugin } from './discovery/plugin-discovery'

export const PLUGIN_DESKTOP_METHOD = 'runtime-ipc.plugin'

export type PluginDesktopSnapshot = {
  approved: { plugin: ValidDiscoveredPlugin; revision: string }[]
  blocked: string[]
  commands: readonly PluginCommandRegistration[]
  runnable: string[]
  languages: PluginLanguagePackRegistration[]
}

export type PluginWindowAction = { pluginKey: string } & (
  | { kind: 'view'; key: string; body: PluginViewRequestBody }
  | {
      kind: 'confirm'
      caller?: number
      subject: Parameters<PluginDesktopFrameServices['confirm']>[1]
    }
  | { kind: 'external'; caller: number; url: string; click?: PluginLinkClick; granted: boolean }
  | { kind: 'save'; caller: number; input: Parameters<PluginDesktopFrameServices['saveFile']>[1] }
  | { kind: 'insert-chat-input'; caller: number; input: PluginChatInput }
)

export type PluginDevAction = {
  [K in keyof PluginViewDesktop]: {
    kind: 'dev'
    method: K
    params: Parameters<PluginViewDesktop[K]>[0]
  }
}[keyof PluginViewDesktop]

export type PluginDesktopAction =
  | PluginDevAction
  | { kind: 'inspect'; pluginKey: string }
  | PluginWindowAction
  | { kind: 'snapshot'; snapshot: PluginDesktopSnapshot }
  | { kind: 'clear'; pluginKey: string }
  | {
      kind: 'prepare'
      pluginKey: string
      surface: 'panel' | 'editor'
      id: string
      theme: PluginFrameTheme | null
    }

export type PluginDesktopRequest =
  | { kind: 'editorOwner'; pluginKey: string; filePath: string; alias?: string }
  | { kind: 'logs'; pluginKey: string; cursor?: string }
  | { kind: 'image'; url: string; method: string; range: string | null }
  | { kind: 'verify'; pluginKey: string; rootDir: string; contentHash: string | null }
  | { kind: 'log'; pluginKey: string; level: 'warn' | 'error'; line: string }

export class PluginDesktopState {
  private approved = new Map<
    string,
    PluginDesktopSnapshot['approved'][number] & { approval: symbol }
  >()
  private blocked = new Set<string>()
  private runnable = new Set<string>()
  private commands: readonly PluginCommandRegistration[] = []
  private current = false

  replace(snapshot: PluginDesktopSnapshot): void {
    this.approved = new Map(
      snapshot.approved.map((entry) => {
        const key = entry.plugin.pluginKey
        const prior = this.current ? this.approved.get(key) : undefined
        const { plugin, revision } = entry
        if (prior && prior.revision === revision && isDeepStrictEqual(prior.plugin, plugin)) {
          return [key, prior]
        }
        // A dev edit can refresh a frame without interrupting continuous approval of the same plugin.
        const approval =
          prior &&
          prior.plugin.rootDir === plugin.rootDir &&
          prior.plugin.contentHash === plugin.contentHash &&
          isDeepStrictEqual(prior.plugin.manifest, plugin.manifest)
            ? prior.approval
            : Symbol()
        return [key, { plugin, revision, approval }]
      })
    )
    this.blocked = new Set(snapshot.blocked)
    this.runnable = new Set(snapshot.runnable)
    this.commands = snapshot.commands
    this.current = true
  }

  disconnect(): void {
    this.current = false
  }

  readonly available = () => this.current
  readonly findApprovedPlugin = (key: string) => this.approved.get(key)?.plugin ?? null
  readonly approval = (key: string) => (this.current ? this.approved.get(key)?.approval : undefined)
  readonly revision = (key: string) => this.approved.get(key)?.revision
  readonly listPluginKeys = () => [...this.approved.keys(), ...this.blocked]
  readonly isKillListed = (key: string) => this.blocked.has(key)
  readonly chords = {
    commands: () => this.commands,
    isRunnable: (key: string) => this.current && this.runnable.has(key)
  }
}
