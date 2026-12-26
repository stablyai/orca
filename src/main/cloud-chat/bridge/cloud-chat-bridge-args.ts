import {
  isCloudChatAgent,
  type CloudChatAgent
} from '../../../shared/agent-launch/cloud/cloud-chat-agent'

export type CloudChatBridgeProgram = {
  agent: CloudChatAgent
  stateDirectory: string
  /** The vendor's CLI as Orca resolved it. */
  command: string
  prefixArgs: readonly string[]
}

export const cloudChatBridgeArgs = {
  write: ({ agent, stateDirectory, command, prefixArgs }: CloudChatBridgeProgram): string[] => [
    agent,
    stateDirectory,
    command,
    ...prefixArgs
  ],
  read: ([
    agent = '',
    stateDirectory,
    command,
    ...prefixArgs
  ]: readonly string[]): CloudChatBridgeProgram => {
    if (!isCloudChatAgent(agent) || !stateDirectory || !command) {
      throw new Error(
        'usage: cloud-chat-bridge-entry <cloud agent> <state directory> <command> [...arguments]'
      )
    }
    return { agent, stateDirectory, command, prefixArgs }
  }
}
