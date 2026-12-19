import type {
  AgentSessionModPaneOperation,
  AgentSessionModPaneResult
} from '../../../../../../shared/agent-session/mod-panes/agent-session-mod-panes'
import { isRecord } from '../../../../../../shared/agent-session/mod-panes/tree/mod-pane-tree-props'

export type ModClientModule = {
  files: { key: string; source: string }[]
  runtime: string
  entry: string
  component: string
  limits: Record<string, unknown>
}

type Act = (operation: AgentSessionModPaneOperation) => Promise<AgentSessionModPaneResult>

const MAX_SOURCE_CHARS = 8_000_000
// By chat, then by plugin and the hash of its modules.
const loaded = new WeakMap<Act, Map<string, Promise<unknown>>>()

function readModule(answer: unknown, path: string): ModClientModule | null {
  if (!isRecord(answer) || !Array.isArray(answer.files) || !Array.isArray(answer.modules)) {
    return null
  }
  const files = answer.files.flatMap((file) =>
    isRecord(file) && typeof file.key === 'string' && typeof file.source === 'string'
      ? [{ key: file.key, source: file.source }]
      : []
  )
  const module = answer.modules.find((one) => isRecord(one) && one.module === path)
  const { runtime, limits } = answer
  const held = (key: unknown): key is string => files.some((file) => file.key === key)
  return isRecord(module) &&
    held(runtime) &&
    held(module.entry) &&
    typeof module.component === 'string' &&
    files.reduce((total, file) => total + file.source.length, 0) <= MAX_SOURCE_CHARS
    ? {
        files,
        runtime,
        entry: module.entry,
        component: module.component,
        limits: isRecord(limits) ? limits : {}
      }
    : null
}

/** One mini-app's compiled code; null when the agent has none that can run. */
export async function loadModClientModule(
  act: Act,
  { plugin, hash, path }: { plugin: string; hash: string; path: string }
): Promise<ModClientModule | null> {
  const byPlugin = loaded.get(act) ?? new Map<string, Promise<unknown>>()
  loaded.set(act, byPlugin)
  const key = `${plugin}\u0000${hash}`
  const asked =
    byPlugin.get(key) ??
    act({ action: 'client-module', plugin }).then((result) => {
      if (result.status !== 'ok') {
        byPlugin.delete(key)
        return null
      }
      return result.module
    })
  byPlugin.set(key, asked)
  return readModule(await asked, path)
}
