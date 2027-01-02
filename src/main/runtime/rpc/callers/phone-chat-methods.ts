/** All a teammate's phone may call when it accepted a shared agent with its own sign-in: what the
 *  phone's shared chat uses. Listed by name, so a method added later is refused until someone adds it
 *  here. Each keeps its own `share` check on what it names. */
export const PHONE_CHAT_METHODS: ReadonlySet<string> = new Set([
  // Its connection.
  'status.get',
  'pairing.getEndpoints',
  'pairing.provisionRelay',
  'pairing.renewPhonePass',
  // The agent and its chats.
  'bots.list',
  'bots.avatar.read',
  'bots.chatTree',
  'bots.chat.open',
  'bots.teamShares.levelsSeen',
  'bots.session.start',
  // Reading a chat.
  'agentSession.subscribe',
  'agentSession.unsubscribe',
  'agentSession.subscribeStatus',
  'agentSession.history',
  'agentSession.item',
  'agentSession.currentRequests',
  'agentSession.options',
  'agentSession.modelCatalog',
  'agentSession.readVisual',
  'agentSession.readVisualImage',
  // Writing in a chat.
  'agentSession.send',
  'agentSession.cancel',
  'agentSession.respondToApproval',
  'agentSession.respondToQuestion',
  'agentSession.setOption',
  'agentSession.setTargetSelection',
  'agentSession.queuedMessageUpdate',
  'agentSession.queuedMessageEditHold',
  'agentSession.queuedMessageSend',
  'agentSession.queuedMessageDelete',
  'agentSession.queuedMessageMove',
  'agentSession.queuedMessagesResume',
  // A chat's files.
  'agentSessionAttachment.read',
  'agentSessionAttachment.readTextChunk',
  'agentSessionAttachment.uploadStart',
  'agentSessionAttachment.uploadAppend',
  'agentSessionAttachment.uploadCommit',
  'agentSessionAttachment.uploadAbort'
])
