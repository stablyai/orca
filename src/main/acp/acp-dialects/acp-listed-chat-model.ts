/** A listed chat model and the choices a CLI model id encodes for it. */
export type AcpListedChatModel = {
  model: string
  effort?: string
  fastMode: 'true' | 'false'
  thinking: 'true' | 'false'
}
