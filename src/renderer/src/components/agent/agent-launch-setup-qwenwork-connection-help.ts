import type { AgentPickerEntry } from '../../../../shared/agent-launch/picker/agent-launch-picker'

/** QwenWork lists models only while its desktop app runs with local control enabled and is signed in. */
export function qwenWorkNeedsDesktopConnection(entry: AgentPickerEntry): boolean {
  return (
    entry.agent === 'qwenwork' &&
    (entry.catalogRead === 'failed' ||
      (entry.catalog.origin === 'unknown' && !entry.catalog.unavailable))
  )
}
