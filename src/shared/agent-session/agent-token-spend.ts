/** What one provider frame says a chat's agent used. */
export type AgentTokenSpend = {
  tokens: number
  /** The provider's own total for the whole session; it also covers use that no frame showed. */
  sessionTotal?: number
  /** Where the frame sits in its stream; a later attach can replay it. */
  from?: { stream: string; position: number }
}
