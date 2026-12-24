/** Resolves once the launcher takes the request; rejects when it doesn't. */
export type AddBotToHomeScreen = (botId: string) => Promise<void>
