import {
  BATCH_OPTIONS,
  hasMetaExitFlag,
  parseBatchStepTokens
} from '../observation/agent-browser-passthrough-frame-scope'

// Commands whose first operand is an element, where agent-browser reads a bare `e2` as a ref.
const ELEMENT_FIRST_COMMANDS = new Set([
  'click',
  'dblclick',
  'hover',
  'focus',
  'check',
  'uncheck',
  'fill',
  'type',
  'select',
  'scrollintoview',
  'upload',
  'highlight',
  'download',
  'drag'
])

// Free text such as `keyboard type e2` is not a ref; explicit `@e2`/`ref=e2` are refs anywhere.
export function passthroughElementArgs([command, ...operands]: readonly string[]): string[] {
  if (command === 'batch') {
    const elements: string[] = []
    for (const step of operands) {
      if (BATCH_OPTIONS.has(step)) {
        continue
      }
      const stepArgs = parseBatchStepTokens(step)
      if (stepArgs[0] === 'snapshot' && !hasMetaExitFlag(stepArgs)) {
        break
      }
      elements.push(...passthroughElementArgs(stepArgs))
    }
    return elements
  }
  const explicit = operands.filter((arg) => arg.startsWith('@') || arg.startsWith('ref='))
  const firstPositional = operands.find((arg) => !arg.startsWith('-'))
  return command && ELEMENT_FIRST_COMMANDS.has(command) && firstPositional
    ? [firstPositional, ...explicit]
    : explicit
}
