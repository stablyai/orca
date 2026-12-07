// Whether the cloud posts its progress message in a bot's Slack conversations: on (absent), off in
// direct messages, or off. Off, the pickup and finished reactions and the bot's reply still go.
export const CONNECTOR_BOT_PROGRESS_MESSAGE_CHOICES = ['on', 'off-in-dms', 'off'] as const
