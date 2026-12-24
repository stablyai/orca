export class StructuredMailObsoleteError extends Error {}

export class StructuredMailNoRunningAgentError extends Error {
  constructor(readonly final: boolean) {
    super()
  }
}
