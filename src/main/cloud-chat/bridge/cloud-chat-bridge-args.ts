export type CloudChatBridgeProgram = {
  stateDirectory: string
  /** The vendor's CLI as Orca resolved it. */
  command: string
  prefixArgs: readonly string[]
}

export const cloudChatBridgeArgs = {
  write: ({ stateDirectory, command, prefixArgs }: CloudChatBridgeProgram): string[] => [
    stateDirectory,
    command,
    ...prefixArgs
  ],
  read: ([stateDirectory, command, ...prefixArgs]: readonly string[]): CloudChatBridgeProgram => {
    if (!stateDirectory || !command) {
      throw new Error('usage: cloud-chat-bridge-entry <state directory> <command> [...arguments]')
    }
    return { stateDirectory, command, prefixArgs }
  }
}
