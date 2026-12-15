import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import type { AgentPickerEntry } from '../../../../shared/agent-launch/picker/agent-launch-picker'

export function qwenWorkPickerEntries(): AgentPickerEntry[] {
  return [
    {
      agent: 'qwenwork',
      label: getAgentLabel('qwenwork'),
      rows: [{ kind: 'chat', agent: 'qwenwork' }],
      surfaces: ['chat'],
      defaultSurface: 'chat',
      terminal: {},
      structured: {},
      catalog: { origin: 'unknown' }
    }
  ]
}
