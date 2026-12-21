import { dirname, join } from 'node:path'
import { parseHooksJsonText } from '../../agent-hooks/installation/configuration/hooks-json-read'
import { ConcurrentFileEditError } from '../../filesystem/concurrent-file-edit-guard'
import * as kb from './agent-view-keybindings'
import * as bp from './agent-view-binding-plan'
import * as av from './agent-view-install'
import { serializeClaudeAgentViewConfig } from './agent-view-config-lock'

export type ClaudeAgentViewReconcileOutcome =
  | { status: 'installed' | 'cleaned' | 'noop' }
  | { status: 'unresolved'; path: string; detail: string }

const UNPARSABLE = 'Could not parse Claude keybindings.json; left unchanged.'
const NOOP: ClaudeAgentViewReconcileOutcome = { status: 'noop' }

export async function reconcileClaudeAgentViewConfig(
  configPath: string,
  enabled: boolean
): Promise<ClaudeAgentViewReconcileOutcome> {
  return await serializeClaudeAgentViewConfig(configPath, async () => {
    const configDir = dirname(configPath)
    const markerPath = join(configDir, bp.markerName)
    const path = join(configDir, 'keybindings.json')
    try {
      await av.withAgentViewCas(() => av.retireLegacyClaudeAgentView(configPath))
      return await av.withAgentViewCas(async (): Promise<ClaudeAgentViewReconcileOutcome> => {
        const markerSnap = await av.readGuardedText(markerPath)
        const previous = markerSnap.raw === null ? undefined : parseHooksJsonText(markerSnap.raw)
        if (!enabled && previous?.owner !== bp.ownership.owner) {
          const detail = 'Could not parse Claude Agent View marker; left unchanged.'
          return markerSnap.raw !== null && previous === null
            ? { status: 'unresolved', path: markerPath, detail }
            : NOOP
        }
        const bindingsSnap = await av.readGuardedText(path)
        const raw = bindingsSnap.raw
        const config = kb.parseClaudeAgentViewBindings(raw)
        if (enabled) {
          const plan = config ? bp.planClaudeAgentViewInstall(raw, config, previous) : null
          if (!config || !plan?.marker) {
            return config ? NOOP : { status: 'unresolved', path, detail: UNPARSABLE }
          }
          if (plan.config !== config) {
            const s = kb.serializeClaudeAgentViewBindings(raw, plan.config)
            await av.writeGuardedJson(path, bindingsSnap, plan.config, s)
          }
          await av.writeGuardedJson(markerPath, markerSnap, plan.marker)
          return { status: 'installed' }
        }
        if (!previous) {
          return NOOP
        }
        const plan = bp.planClaudeAgentViewDisable(config, previous)
        const cleaned = Boolean(config && raw !== null && plan.config && plan.removals.length > 0)
        if (cleaned && raw !== null && plan.config) {
          const s = kb.removeClaudeAgentViewBindings(raw, plan.removals)
          await av.writeGuardedJson(path, bindingsSnap, plan.config, s)
        }
        await av.writeGuardedJson(markerPath, markerSnap, plan.marker)
        return config
          ? { status: cleaned ? 'cleaned' : 'noop' }
          : { status: 'unresolved', path, detail: UNPARSABLE }
      })
    } catch (error) {
      if (error instanceof ConcurrentFileEditError) {
        return { status: 'unresolved', path, detail: error.message }
      }
      throw error
    }
  })
}
