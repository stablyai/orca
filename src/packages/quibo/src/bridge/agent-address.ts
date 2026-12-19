// Factory agents are addressed by a stable name such as `architect` or `worker-et-9903`.
const AGENT_ADDRESS = /^[a-z][a-z0-9]*(?:[-_.][a-z0-9]+)*$/i
const MAX_ADDRESS_LENGTH = 64

export function isAgentAddress(value: string): boolean {
  return value.length <= MAX_ADDRESS_LENGTH && AGENT_ADDRESS.test(value)
}
