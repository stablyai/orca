// Electron-free: shared by the orchestration database writer thread and its client.

export type BotChatWorkspaceLinkRow = {
  workspaceId: string
  instanceId: string
  chatId: string
}

export type OrchestrationWriterArgs = {
  saveBotChatWorkspaceLink: {
    botId: string
    workspaceId: string
    instanceId: string
    chatId: string
  }
  removeBotChatWorkspaceLink: { botId: string; workspaceId: string; chatId: string }
  readBotChatWorkspaceLinks: { botId: string }
  readLinkedBotIds: undefined
  hasPairedServerCards: { botId: string }
}

export type OrchestrationWriterResults = {
  saveBotChatWorkspaceLink: boolean
  removeBotChatWorkspaceLink: boolean
  readBotChatWorkspaceLinks: BotChatWorkspaceLinkRow[]
  readLinkedBotIds: string[]
  hasPairedServerCards: boolean
}

export type OrchestrationWriterRequest =
  | {
      id: number
      path: string
      write: 'saveBotChatWorkspaceLink'
      args: OrchestrationWriterArgs['saveBotChatWorkspaceLink']
    }
  | {
      id: number
      path: string
      write: 'removeBotChatWorkspaceLink'
      args: OrchestrationWriterArgs['removeBotChatWorkspaceLink']
    }
  | {
      id: number
      path: string
      write: 'readBotChatWorkspaceLinks'
      args: OrchestrationWriterArgs['readBotChatWorkspaceLinks']
    }
  | {
      id: number
      path: string
      write: 'readLinkedBotIds'
      args: undefined
    }
  | {
      id: number
      path: string
      write: 'hasPairedServerCards'
      args: OrchestrationWriterArgs['hasPairedServerCards']
    }

export type OrchestrationWriterResponse =
  | { id: number; ok: true; value: unknown }
  | { id: number; ok: false; error: string }
