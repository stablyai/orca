/** Transcripts live on the host that ran the agent, which is also where resume launches it and
 *  where a chat fork exports from or imports into; spread into the execution-host routes. */
export const MOBILE_AI_VAULT_RPC_METHODS = [
  'aiVault.appendChatForkImport',
  'aiVault.beginChatForkImport',
  'aiVault.cancelChatForkImport',
  'aiVault.commitChatForkImport',
  'aiVault.exportChatFork',
  'aiVault.listSessions',
  'aiVault.prepareSessionHandoffPrompt',
  'aiVault.prepareSessionResume',
  'aiVault.readChatForkExport',
  'aiVault.releaseChatForkExport',
  'aiVault.resolveSessionTitles',
  'aiVault.searchSessions',
  'aiVault.searchStatus'
] as const
