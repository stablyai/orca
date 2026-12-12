import { isProviderRecord } from '../../../provider-process/provider-json-record'
import { pluginContextMarker } from '../../../../shared/agent-session/journal/agent-session-plugin-context'

function parseObject(line: string) {
  try {
    const value: unknown = JSON.parse(line)
    return isProviderRecord(value) ? value : null
  } catch {
    return null
  }
}

function claudeMarker(frame: Record<string, unknown>) {
  const event = frame.hook_event
  if (frame.outcome !== 'success' || (event !== 'SessionStart' && event !== 'UserPromptSubmit')) {
    return null
  }
  const output =
    typeof frame.stdout === 'string' && frame.stdout.trim() ? frame.stdout : frame.output
  if (typeof output !== 'string' || !output.includes('[orca-context:')) {
    return null
  }
  const hook = parseObject(output)?.hookSpecificOutput
  return isProviderRecord(hook) && hook.hookEventName === event
    ? pluginContextMarker(hook.additionalContext)
    : null
}

function codexRun(
  payload: Record<string, unknown>
): { run: Record<string, unknown>; entries: unknown[] } | null {
  const run = payload.run
  return isProviderRecord(run) &&
    run.status === 'completed' &&
    (run.eventName === 'sessionStart' || run.eventName === 'userPromptSubmit') &&
    Array.isArray(run.entries)
    ? { run, entries: run.entries }
    : null
}

function entryMarker(entry: unknown) {
  return isProviderRecord(entry) && entry.kind === 'context'
    ? pluginContextMarker(entry.text)
    : null
}

export function pluginContextRow(provider: string, kind: string, payload: unknown) {
  if (!isProviderRecord(payload)) {
    return null
  }
  if (provider === 'claude' && kind === 'message:system:hook_response') {
    return claudeMarker(payload)
  }
  if (provider === 'codex' && kind === 'notification:hook/completed') {
    const context = codexRun(payload)
    if (context) {
      for (const entry of context.entries) {
        const marker = entryMarker(entry)
        if (marker) {
          return marker
        }
      }
    }
  }
  return null
}

// Relay replay only needs the marker. The agent already consumed the private context.
export function omitPluginContext(line: string): string {
  if (!line.includes('[orca-context:')) {
    return line
  }
  const frame = parseObject(line)
  if (frame?.type === 'system' && frame.subtype === 'hook_response') {
    const marker = claudeMarker(frame)
    if (marker) {
      const stdout = JSON.stringify({
        hookSpecificOutput: { hookEventName: frame.hook_event, additionalContext: marker.marker }
      })
      return JSON.stringify({ ...frame, stdout, output: stdout, stderr: '' })
    }
  }
  if (frame?.method === 'hook/completed' && isProviderRecord(frame.params)) {
    const context = codexRun(frame.params)
    if (context && context.entries.some(entryMarker)) {
      const entries = context.entries.map((entry) => {
        const marker = entryMarker(entry)
        return marker ? { kind: 'context', text: marker.marker } : entry
      })
      return JSON.stringify({
        ...frame,
        params: { ...frame.params, run: { ...context.run, entries } }
      })
    }
  }
  return line
}
