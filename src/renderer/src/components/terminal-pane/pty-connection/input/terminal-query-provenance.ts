import { isTerminalQueryReply } from '../../../../../../shared/terminal/protocol/queries/terminal-query-reply'

export function isGeneratedTerminalQueryReply(data: string, wasUserInput: boolean): boolean {
  return !wasUserInput && isTerminalQueryReply(data)
}
