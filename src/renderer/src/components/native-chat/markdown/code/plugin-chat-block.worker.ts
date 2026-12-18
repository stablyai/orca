import { renderChatBlock, type ChatBlockInput } from './plugin-chat-block'

self.onmessage = async ({ data }: MessageEvent<ChatBlockInput>) => {
  // Never send a plugin exception (which can include source text) to the application.
  try {
    self.postMessage(await renderChatBlock(data))
  } catch {
    self.postMessage(null)
  }
}
