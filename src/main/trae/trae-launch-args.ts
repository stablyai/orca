import { StructuredAgentArgumentsError } from '../native-chat/agent-launch/structured-agent-arguments-error'

export function traeUserLaunchArgs(tokens: readonly string[]): string[] {
  const forwarded: string[] = []
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!
    const separator = token.indexOf('=')
    const option = separator === -1 ? token : token.slice(0, separator)
    if (option !== '--disallowed-tool') {
      throw new StructuredAgentArgumentsError(
        'Trae',
        option,
        token.startsWith('-') ? 'unsupportedOption' : 'positionalPrompt'
      )
    }
    const value = separator === -1 ? tokens[++index] : token.slice(separator + 1)
    if (!value?.trim() || value.startsWith('-')) {
      throw new StructuredAgentArgumentsError('Trae', option, 'missingValue')
    }
    forwarded.push(option, value)
  }
  return forwarded
}
